"""API và trang web cho Đọc báo sáng.

`python server.py` nạp site/data vào SQLite, chạy ở bước build để khởi động nhanh. Khi chạy, máy chủ
định kỳ lấy phần còn thiếu từ GitHub Pages. Nhờ vậy không cần database riêng: khởi động lại vẫn đủ dữ liệu.
"""
import asyncio
import json
import logging
import os
import re
import sqlite3
import tempfile
import threading
import time
import unicodedata
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles

import collect as c
import gold
import reader

log = logging.getLogger("uvicorn.error")
SITE = c.ROOT / "site"
DATABASE = Path(os.environ.get("DATABASE_PATH", Path(tempfile.gettempdir()) / "doc-bao-sang.db"))
UPSTREAM = os.environ.get("UPSTREAM_URL", "https://hctvip.github.io/doc-bao-sang/data")
REFRESH_SECONDS = int(os.environ.get("REFRESH_SECONDS", 1800))
SOURCE_PAGES = threading.Semaphore(4)  # số trang nguồn tải cùng lúc, để nhẹ cho cả hai bên
GOLD_SECONDS = 900
MONTH = r"^\d{4}-(0[1-9]|1[0-2])$"
FIELDS = "title, url, code, published, source, topic, summary, image"
DATE = r"^\d{4}-\d{2}-\d{2}$"
MONTH_OR_DAY = r"^\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?$"


def words(text):
    text = unicodedata.normalize("NFC", text).lower()
    return re.sub(r"[\W_]+", " ", text).strip()


def fold(text):
    text = unicodedata.normalize("NFD", text)
    return "".join(ch for ch in text if not unicodedata.combining(ch)).replace("đ", "d")


def match_expression(query):
    """Từ nguyên vẹn, riêng từ cuối được gõ dở. Gõ không dấu thì bỏ qua dấu."""
    text = words(query)
    if not text:
        return None
    column = "folded" if fold(text) == text else "exact"
    parts = [f'"{word}"' for word in text.split()]
    return f"{column} : ({' AND '.join(parts)}*)"


def connect(path=None):
    connection = sqlite3.connect(path or DATABASE, timeout=30)
    connection.row_factory = sqlite3.Row
    return connection


def create_schema(db):
    db.executescript("""
        CREATE TABLE articles (
            id INTEGER PRIMARY KEY, url TEXT UNIQUE NOT NULL, title TEXT NOT NULL, code TEXT,
            published TEXT NOT NULL, month TEXT NOT NULL, source TEXT NOT NULL, topic TEXT NOT NULL,
            summary TEXT, image TEXT);
        CREATE INDEX by_published ON articles (published DESC, id);
        CREATE INDEX by_source ON articles (source, published DESC);
        CREATE INDEX by_group ON articles (source, topic, published);
        CREATE INDEX by_topic ON articles (topic, published DESC);
        CREATE VIRTUAL TABLE search USING fts5(exact, folded, content='', tokenize="unicode61 remove_diacritics 0");
        CREATE TABLE contents (url TEXT PRIMARY KEY, body TEXT NOT NULL);
        CREATE TABLE editions (date TEXT PRIMARY KEY, body TEXT NOT NULL);
    """)


def store_articles(db, rows):
    for row in rows:
        inserted = db.execute(
            "INSERT OR IGNORE INTO articles (url, title, code, published, month, source, topic) VALUES (?,?,?,?,?,?,?)",
            (row["url"], row["title"], row.get("code"), row["published"], row["published"][:7], row["source"], row["topic"]))
        if inserted.rowcount:
            text = words(f"{row['title']} {row.get('code') or ''}")
            db.execute("INSERT INTO search (rowid, exact, folded) VALUES (?,?,?)", (inserted.lastrowid, text, fold(text)))
        elif row["topic"] != c.OTHER_TOPIC:
            db.execute("UPDATE articles SET topic = ? WHERE url = ? AND topic = ?", (row["topic"], row["url"], c.OTHER_TOPIC))
        if row.get("image") or row.get("summary"):  # chỉ số báo mới có, kho lưu trữ thì không
            db.execute("UPDATE articles SET image = ?, summary = ? WHERE url = ?", (row.get("image"), row.get("summary"), row["url"]))


def store_edition(db, edition):
    db.execute("INSERT OR REPLACE INTO editions VALUES (?,?)", (edition["date"], json.dumps(edition, ensure_ascii=False)))


def build_database():
    started = time.monotonic()
    draft = DATABASE.with_suffix(".tmp")  # đổi tên khi xong, để không bao giờ dùng database dở dang
    draft.unlink(missing_ok=True)
    with connect(draft) as db:
        create_schema(db)
        for path in sorted(c.ARCHIVE.glob("*.json"), reverse=True):
            store_articles(db, json.loads(path.read_text("utf-8")))
        for date in c.edition_dates():
            edition = c.load(date)
            store_edition(db, edition)
            store_articles(db, edition["items"])
        count = db.execute("SELECT count(*) FROM articles").fetchone()[0]
    db.close()
    draft.replace(DATABASE)
    log.info("Đã nạp %s tin trong %.1f giây", count, time.monotonic() - started)


class GoldPrices:
    """Giá vàng, đọc lại từ các thương hiệu nhiều nhất 15 phút một lần và chỉ khi có người xem.

    Đang có giá thì trả ngay và đọc giá mới ở luồng riêng, để người xem không phải chờ trang của các thương hiệu."""

    def __init__(self):
        self.lock = threading.Lock()
        self.prices = None
        self.checked = float("-inf")

    def get(self):
        with self.lock:
            self.prices = self.prices or gold.load()
            stale = time.monotonic() - self.checked > GOLD_SECONDS
            if stale:
                self.checked = time.monotonic()
            ready = bool(self.prices["shops"])
        if stale and ready:
            threading.Thread(target=self.update, daemon=True).start()
        elif stale:
            self.update()
        return self.prices

    def update(self):
        shops = gold.read_prices(self.prices)["shops"]
        with self.lock:  # lịch sử có thể vừa được gộp thêm trong lúc đọc giá
            self.prices = gold.add_history({"shops": shops, "history": self.prices["history"]})

    def merge_history(self, saved):
        """Máy chủ khởi động lại là quên, nên lịch sử lấy từ file do lượt thu thập hằng ngày ghi."""
        with self.lock:
            now = self.prices or gold.load()
            days = {day["date"]: day for day in [*saved["history"], *now["history"]]}
            self.prices = {"shops": now["shops"] or saved["shops"], "history": [days[key] for key in sorted(days)]}


gold_prices = GoldPrices()


def refresh():
    """Lấy số báo mới nhất và mọi ngày, tháng còn thiếu kể từ lần build."""
    def read(name):
        return json.loads(c.fetch(f"{UPSTREAM}/{name}"))

    index = read("index.json")
    with connect() as db:
        known = {row[0] for row in db.execute("SELECT date FROM editions")}
        newest_month = db.execute("SELECT max(month) FROM articles").fetchone()[0] or ""
    dates = [date for date in index["dates"] if re.match(DATE, date)]
    editions = [read(f"{date}.json") for date in dates if date not in known or date == dates[0]]
    months = [month for month in index["months"] if re.match(MONTH, month) and month >= newest_month]
    # Chỉ cần đọc lại file tháng khi thiếu nhiều hơn một ngày.
    archives = [read(f"archive/{month}.json") for month in months] if len(editions) > 1 else []
    with connect() as db:
        for rows in archives:
            store_articles(db, rows)
        for edition in editions:
            store_edition(db, edition)
            store_articles(db, edition["items"])
    gold_prices.merge_history(read("gold.json"))


async def refresh_forever():
    while True:
        try:
            await asyncio.to_thread(refresh)
        except Exception as error:  # mất mạng thì giữ dữ liệu đang có, lần sau thử lại
            log.warning("Không cập nhật được số báo mới: %r", error)
        await asyncio.sleep(REFRESH_SECONDS)


@asynccontextmanager
async def lifespan(_):
    if not DATABASE.exists():
        await asyncio.to_thread(build_database)
    task = asyncio.create_task(refresh_forever())
    yield
    task.cancel()


app = FastAPI(title="Đọc báo sáng", version="1.0", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=1000)


@app.middleware("http")
async def revalidate(request, call_next):
    """Buộc trình duyệt hỏi lại máy chủ, để sau khi deploy không còn chạy giao diện cũ trong bộ nhớ đệm."""
    response = await call_next(request)
    response.headers.setdefault("Cache-Control", "no-cache")
    return response


@app.api_route("/api/health", methods=["GET", "HEAD"])
def health():
    with connect() as db:
        return {"ok": True, "articles": db.execute("SELECT count(*) FROM articles").fetchone()[0]}


@app.get("/api/index")
def index():
    """Danh sách số báo và các giá trị dùng cho bộ lọc."""
    with connect() as db:
        dates = [row[0] for row in db.execute("SELECT date FROM editions ORDER BY date DESC")]
        months = [row[0] for row in db.execute("SELECT DISTINCT month FROM articles ORDER BY month DESC")]
    sources = json.loads((c.ROOT / "sources.json").read_text("utf-8"))
    return {
        "dates": dates,
        "months": months,
        "sources": list(dict.fromkeys(source["name"] for source in sources)),
        "topics": list(dict.fromkeys(source["topic"] for source in sources)),
    }


@app.get("/api/editions/{date}")
def edition(date: str):
    with connect() as db:
        row = db.execute("SELECT body FROM editions WHERE date = ?", (date,)).fetchone()
    if row is None:
        raise HTTPException(404, "Không có số báo ngày này")
    return Response(row["body"], media_type="application/json")


@app.get("/api/articles")
def articles(
    q: Annotated[str, Query(max_length=200, description="Từ khoá, có dấu hoặc không dấu")] = "",
    start: Annotated[str | None, Query(alias="from", pattern=MONTH_OR_DAY, description="Từ ngày YYYY-MM-DD hoặc tháng YYYY-MM")] = None,
    end: Annotated[str | None, Query(alias="to", pattern=MONTH_OR_DAY, description="Đến hết ngày YYYY-MM-DD hoặc tháng YYYY-MM")] = None,
    source: str | None = None,
    topic: str | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    """`groups` đếm tin theo từng nguồn và chuyên mục, chưa tính bộ lọc source và topic."""
    expression = match_expression(q)
    if q.strip() and expression is None:
        return {"total": 0, "groups": [], "items": []}

    def conditions(*pairs):
        used = [(condition, value) for condition, value in pairs if value]
        return " AND ".join(["1", *(condition for condition, _ in used)]), [value for _, value in used]

    # published luôn ở giờ Việt Nam, dạng ISO, nên so chuỗi là đủ; "~" đứng sau mọi ký tự của ngày giờ.
    period = (("id IN (SELECT rowid FROM search WHERE search MATCH ?)", expression),
              ("published >= ?", start), ("published <= ?", end and end + "~"))
    with connect() as db:
        clause, values = conditions(*period)
        groups = [dict(row) for row in db.execute(
            f"SELECT source, topic, count(*) AS total FROM articles WHERE {clause} GROUP BY source, topic", values)]
        total = sum(group["total"] for group in groups
                    if source in (None, "", group["source"]) and topic in (None, "", group["topic"]))
        clause, values = conditions(*period, ("source = ?", source), ("topic = ?", topic))
        rows = db.execute(f"SELECT {FIELDS} FROM articles WHERE {clause} "
                          "ORDER BY published DESC, id LIMIT ? OFFSET ?", [*values, limit, offset]).fetchall()
    return {"total": total, "groups": groups, "items": [dict(row) for row in rows]}


def load_article(url):
    """Trả về (tin, nội dung). Nội dung là None khi trang nguồn đang lỗi."""
    with connect() as db:
        row = db.execute(f"SELECT {FIELDS} FROM articles WHERE url = ?", (url,)).fetchone()
        saved = db.execute("SELECT body FROM contents WHERE url = ?", (url,)).fetchone()
    if row is None:  # chỉ mở link đã thu thập, để không ai dùng máy chủ này tải trang tuỳ ý
        raise HTTPException(404, "Không có tin này")
    if saved:
        return dict(row), json.loads(saved["body"])
    try:
        with SOURCE_PAGES:
            content = reader.read(url)
    except Exception as error:
        log.warning("Không đọc được bài %s: %r", url, error)
        return dict(row), None
    with connect() as db:
        db.execute("INSERT OR REPLACE INTO contents VALUES (?,?)", (url, json.dumps(content, ensure_ascii=False)))
        # Tin trong kho lưu trữ chưa có ảnh và trích dẫn, nhớ lại để danh sách lần sau có sẵn.
        db.execute("UPDATE articles SET image = coalesce(image, ?), summary = coalesce(nullif(summary, ''), ?) WHERE url = ?",
                   (content["image"], c.shorten(content["summary"]), url))
    return dict(row), content


KnownUrl = Annotated[str, Query(max_length=1000, description="Link gốc của một tin đã có trong dữ liệu")]


@app.get("/api/article")
def article(url: KnownUrl):
    """Nội dung một bài. `full` sai nghĩa là chỉ có phần giới thiệu; `failed` nghĩa là trang nguồn đang lỗi."""
    found, content = load_article(url)
    if content is None:
        return {**found, "credit": reader.credit(url), "full": False, "failed": True, "blocks": []}
    return {**found, "credit": reader.credit(url), "failed": False, **content, "image": content["image"] or found["image"]}


@app.get("/api/preview")
def preview(url: KnownUrl):
    """Ảnh và trích dẫn của một tin cũ, để hiện trong danh sách."""
    found, content = load_article(url)
    content = content or {"image": None, "summary": ""}
    return {"image": found["image"] or content["image"], "summary": found["summary"] or c.shorten(content["summary"])}


@app.get("/api/gold")
def gold_table():
    """Giá mua, bán vàng (đồng/lượng) của từng thương hiệu và giá vàng miếng SJC theo ngày."""
    return gold_prices.get()


@app.get("/", include_in_schema=False)
def home():
    # Báo cho giao diện biết có API; bản tĩnh trên GitHub Pages không có thẻ này.
    page = (SITE / "index.html").read_text("utf-8")
    return HTMLResponse(page.replace("</head>", '<meta name="api" content="api">\n</head>', 1))


app.mount("/", StaticFiles(directory=SITE), name="site")


if __name__ == "__main__":
    build_database()
