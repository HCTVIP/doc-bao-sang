"""API và trang web cho Đọc báo sáng.

Dữ liệu được nạp vào SQLite trong lúc khởi động từ site/data, sau đó định kỳ lấy số báo mới
từ GitHub Pages. Nhờ vậy không cần database riêng: dịch vụ khởi động lại vẫn có đủ dữ liệu.
"""
import asyncio
import json
import logging
import os
import re
import sqlite3
import tempfile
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

log = logging.getLogger("uvicorn.error")
SITE = c.ROOT / "site"
DATABASE = Path(os.environ.get("DATABASE_PATH", Path(tempfile.gettempdir()) / "doc-bao-sang.db"))
UPSTREAM = os.environ.get("UPSTREAM_URL", "https://hctvip.github.io/doc-bao-sang/data")
REFRESH_SECONDS = int(os.environ.get("REFRESH_SECONDS", 1800))
MONTH = r"^\d{4}-(0[1-9]|1[0-2])$"
DATE = r"^\d{4}-\d{2}-\d{2}$"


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


def connect():
    connection = sqlite3.connect(DATABASE, timeout=30)
    connection.row_factory = sqlite3.Row
    return connection


def create_schema(db):
    db.executescript("""
        CREATE TABLE articles (
            id INTEGER PRIMARY KEY, url TEXT UNIQUE NOT NULL, title TEXT NOT NULL, code TEXT,
            published TEXT NOT NULL, month TEXT NOT NULL, source TEXT NOT NULL, topic TEXT NOT NULL);
        CREATE INDEX by_published ON articles (published DESC, id);
        CREATE INDEX by_source ON articles (source, published DESC);
        CREATE INDEX by_topic ON articles (topic, published DESC);
        CREATE VIRTUAL TABLE search USING fts5(exact, folded, content='', tokenize="unicode61 remove_diacritics 0");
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


def store_edition(db, edition):
    db.execute("INSERT OR REPLACE INTO editions VALUES (?,?)", (edition["date"], json.dumps(edition, ensure_ascii=False)))


def build_database():
    started = time.monotonic()
    DATABASE.unlink(missing_ok=True)
    with connect() as db:
        create_schema(db)
        for path in sorted(c.ARCHIVE.glob("*.json"), reverse=True):
            store_articles(db, json.loads(path.read_text("utf-8")))
        for date in c.edition_dates():
            store_edition(db, c.load(date))
        count = db.execute("SELECT count(*) FROM articles").fetchone()[0]
    log.info("Đã nạp %s tin trong %.1f giây", count, time.monotonic() - started)


def refresh():
    """Lấy các số báo mới nhất đã đăng trên GitHub Pages."""
    def read(name):
        return json.loads(c.fetch(f"{UPSTREAM}/{name}"))

    editions = [read(f"{date}.json") for date in read("index.json")["dates"][:7] if re.match(DATE, date)]
    with connect() as db:
        for edition in editions:
            store_edition(db, edition)
            store_articles(db, edition["items"])


async def refresh_forever():
    while True:
        try:
            await asyncio.to_thread(refresh)
        except Exception as error:  # mất mạng thì giữ dữ liệu đang có, lần sau thử lại
            log.warning("Không cập nhật được số báo mới: %r", error)
        await asyncio.sleep(REFRESH_SECONDS)


@asynccontextmanager
async def lifespan(_):
    await asyncio.to_thread(build_database)
    task = asyncio.create_task(refresh_forever())
    yield
    task.cancel()


app = FastAPI(title="Đọc báo sáng", version="1.0", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=1000)


@app.get("/api/health")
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
    from_month: Annotated[str | None, Query(alias="from", pattern=MONTH, description="Từ tháng, YYYY-MM")] = None,
    to_month: Annotated[str | None, Query(alias="to", pattern=MONTH, description="Đến tháng, YYYY-MM")] = None,
    source: str | None = None,
    topic: str | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 100,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    where, values = ["1"], []
    expression = match_expression(q)
    if q.strip() and expression is None:
        return {"total": 0, "items": []}
    for condition, value in (("id IN (SELECT rowid FROM search WHERE search MATCH ?)", expression),
                             ("month >= ?", from_month), ("month <= ?", to_month),
                             ("source = ?", source), ("topic = ?", topic)):
        if value:
            where.append(condition)
            values.append(value)
    clause = " AND ".join(where)
    with connect() as db:
        total = db.execute(f"SELECT count(*) FROM articles WHERE {clause}", values).fetchone()[0]
        rows = db.execute(f"SELECT title, url, code, published, source, topic FROM articles WHERE {clause} "
                          "ORDER BY published DESC, id LIMIT ? OFFSET ?", [*values, limit, offset]).fetchall()
    return {"total": total, "items": [dict(row) for row in rows]}


@app.get("/", include_in_schema=False)
def home():
    # Báo cho giao diện biết có API; bản tĩnh trên GitHub Pages không có thẻ này.
    page = (SITE / "index.html").read_text("utf-8")
    return HTMLResponse(page.replace("</head>", '<meta name="api" content="api">\n</head>', 1))


app.mount("/", StaticFiles(directory=SITE), name="site")
