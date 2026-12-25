"""Thu thập tin từ các trang chính phủ, ghi thành số báo theo ngày (site/data/YYYY-MM-DD.json).

Chỉ dùng thư viện chuẩn của Python. Mỗi tin lưu tiêu đề, trích dẫn ngắn, link ảnh và link gốc.
Toàn văn do reader.py đọc lúc có người mở bài.
"""
import gzip
import html
import json
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import urljoin, urlsplit

ROOT = Path(__file__).parent
DATA = ROOT / "site" / "data"
ARCHIVE = DATA / "archive"  # mỗi tháng một file, chỉ có tiêu đề và link
OTHER_TOPIC = "Tin khác"
VN = timezone(timedelta(hours=7))
USER_AGENT = "Mozilla/5.0 (compatible; NewsReader/1.0)"
TIMEOUT = 20
ATTEMPTS = 2
MAX_BYTES = 10_000_000
SUMMARY_LENGTH = 220
NEWS_WINDOW = timedelta(hours=36)
DOCUMENT_WINDOW = timedelta(days=7)
KEEP_DAYS = 60  # số báo cũ hơn sẽ bị xoá
DATE_FILE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def clean(text):
    """Bỏ thẻ HTML, giải mã entity, gộp khoảng trắng."""
    text = re.sub(r"<[^>]*>", " ", html.unescape(text or ""))
    return re.sub(r"\s+", " ", html.unescape(text)).strip()


def shorten(text, limit=SUMMARY_LENGTH):
    text = re.sub(r"^(\(Chinhphu\.vn\)|SKĐS)\s*[-–]\s*", "", text)
    if len(text) <= limit:
        return text
    return text[:limit].rsplit(" ", 1)[0].rstrip(",;:-– ") + "…"


def safe_url(url, base=""):
    """Chỉ nhận http(s), để không đưa javascript: hay data: lên trang."""
    url = urljoin(base, html.unescape(url or "").strip())
    parts = urlsplit(url)
    return url if parts.scheme in ("http", "https") and parts.netloc else None


def parse_date(text):
    """Các feed dùng nhiều kiểu ngày. Ngày không ghi múi giờ được hiểu là giờ Việt Nam."""
    text = (text or "").strip()
    text = re.sub(r"([+-]\d{2})$", r"\g<1>00", text)  # "+07" -> "+0700"
    for fmt in ("%m/%d/%Y %I:%M:%S %p", "%m/%d/%Y %H:%M:%S", "%Y-%m-%d %H:%M:%S", "%d/%m/%Y"):
        try:
            return datetime.strptime(text, fmt).replace(tzinfo=VN)
        except ValueError:
            pass
    try:
        value = parsedate_to_datetime(text)
    except (TypeError, ValueError):
        return None
    return (value if value.tzinfo else value.replace(tzinfo=VN)).astimezone(VN)


def parse_rss(body, source):
    items = []
    for node in ET.fromstring(body.strip()).iter("item"):
        title = clean(node.findtext("title"))
        url = safe_url(node.findtext("link"), source["url"])
        published = parse_date(node.findtext("pubDate"))
        if not (title and url and published):
            continue
        enclosure = node.find("enclosure")
        image = safe_url(enclosure.get("url")) if enclosure is not None else None
        items.append({
            "title": title,
            "url": url,
            "summary": shorten(clean(node.findtext("description"))),
            "image": image,
            "published": published.isoformat(),
        })
    return items


def parse_documents(body, source):
    """Bảng "Tất cả văn bản" ở trang chủ vanban.chinhphu.vn."""
    page = body.decode("utf-8", "replace")
    items = []
    for row in re.split(r"<tr\b", page)[1:]:
        link = re.search(r"href=['\"]([^'\"]*docid=\d+[^'\"]*)['\"]", row)
        code = re.search(r'class="code">(.*?)</span>', row, re.S)
        issued = re.search(r'class="issued-date">(.*?)</span>', row, re.S)
        title = re.search(r'class="substract">(.*?)</span>', row, re.S)
        if not (link and code and issued and title):
            continue
        published = parse_date(clean(issued[1]))
        # Cùng một văn bản có nhiều link (khác pageid), nên chuẩn hoá theo docid.
        docid = re.search(r"docid=(\d+)", link[1])[1]
        url = safe_url(f"/?pageid=27160&docid={docid}", source["url"])
        if published and url:
            items.append({
                "title": clean(title[1]),
                "url": url,
                "code": clean(code[1]),
                "published": published.isoformat(),
            })
    return items


PARSERS = {"rss": parse_rss, "documents": parse_documents}


def fetch(url):
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    for attempt in range(ATTEMPTS):
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
                body = response.read(MAX_BYTES)
            return gzip.decompress(body) if body[:2] == b"\x1f\x8b" else body
        except OSError:
            if attempt == ATTEMPTS - 1:
                raise


def collect(source):
    """Trả về (tin, lỗi). Một nguồn hỏng không làm hỏng cả số báo."""
    try:
        items = PARSERS[source["type"]](fetch(source["url"]), source)
        if not items:
            return [], "Không đọc được tin nào, có thể trang đã đổi cấu trúc"
    except Exception as error:
        return [], f"{type(error).__name__}: {error}"
    for item in items:
        item.update(source=source["name"], topic=source["topic"], type=source["type"])
    return items, None


def newest(items, limit):
    return sorted(items, key=lambda item: item["published"], reverse=True)[:limit]


def archived_feeds():
    """Các cặp (nguồn, chuyên mục) đã có trong hai tháng lưu trữ gần nhất."""
    paths = sorted(ARCHIVE.glob("*.json"), reverse=True)[:2]
    return {(row["source"], row["topic"]) for path in paths for row in json.loads(path.read_text("utf-8"))}


def edition_dates():
    return sorted((p.stem for p in DATA.glob("*.json") if DATE_FILE.match(p.stem)), reverse=True)


def load(date):
    path = DATA / f"{date}.json"
    return json.loads(path.read_text("utf-8")) if path.exists() else {"items": []}


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=1) + "\n", "utf-8")


def add_to_archive(items):
    """Gộp tin vào file tháng, không trùng link. Chuyên mục cụ thể được ưu tiên hơn "Tin khác"."""
    ARCHIVE.mkdir(parents=True, exist_ok=True)
    months = {}
    for item in items:
        months.setdefault(item["published"][:7], []).append(item)
    for month, added in months.items():
        path = ARCHIVE / f"{month}.json"
        rows = {row["url"]: row for row in json.loads(path.read_text("utf-8"))} if path.exists() else {}
        for item in added:
            old = rows.get(item["url"])
            if old is None or old["topic"] == OTHER_TOPIC:
                keys = ("title", "url", "code", "published", "source", "topic")
                rows[item["url"]] = {key: item[key] for key in keys if item.get(key)}
        ordered = sorted(rows.values(), key=lambda row: (row["published"], row["url"]), reverse=True)
        lines = ",\n".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in ordered)
        path.write_text(f"[\n{lines}\n]\n", "utf-8")


def write_index():
    months = sorted((p.stem for p in ARCHIVE.glob("*.json")), reverse=True)
    sources = json.loads((ROOT / "sources.json").read_text("utf-8"))
    save(DATA / "index.json", {
        "dates": edition_dates(),
        "months": months,
        "sources": list(dict.fromkeys(source["name"] for source in sources)),
        "topics": list(dict.fromkeys(source["topic"] for source in sources)),
    })


def build_edition(collected, current, seen, now):
    """Giữ tin đã có trong số hôm nay, thêm tin mới chưa từng xuất hiện ở số trước."""
    items = {item["url"]: item for item in current}
    for item in collected:
        window = DOCUMENT_WINDOW if item["type"] == "documents" else NEWS_WINDOW
        age = now - datetime.fromisoformat(item["published"])
        if item["url"] not in seen and item["url"] not in items and age <= window:
            items[item["url"]] = item
    return sorted(items.values(), key=lambda item: item["published"], reverse=True)


def fill_images(items):
    """Vài feed không có ảnh, nên lấy ảnh đại diện từ chính trang bài viết. Lỗi thì để trống."""
    import reader  # reader cũng dùng file này

    def fill(item):
        try:
            found = reader.read(item["url"])
        except Exception as error:
            print(f"Không lấy được ảnh: {item['url']} ({type(error).__name__})")
            return
        item["image"] = found["image"]
        item["summary"] = item.get("summary") or shorten(found["summary"])

    with ThreadPoolExecutor(max_workers=6) as pool:
        list(pool.map(fill, [item for item in items if item["type"] == "rss" and not item.get("image")]))


def main():
    now = datetime.now(VN)
    today = now.date().isoformat()
    DATA.mkdir(parents=True, exist_ok=True)
    sources = json.loads((ROOT / "sources.json").read_text("utf-8"))

    with ThreadPoolExecutor(max_workers=10) as pool:
        results = list(pool.map(collect, sources))

    collected, status, first_time = [], [], []
    archived = archived_feeds()
    for source, (items, error) in zip(sources, results):
        # Báo lớn đăng rất nhiều, nên mỗi lượt chỉ lấy "limit" tin mới nhất. Riêng lần đầu lưu cả feed để có sẵn vài ngày trước.
        collected += newest(items, source.get("limit"))
        if (source["name"], source["topic"]) not in archived:
            first_time += items
        status.append({"name": source["name"], "topic": source["topic"], "ok": error is None})
        print(f"{'LỖI' if error else 'OK ':<4}{len(items):>4}  {source['name']} / {source['topic']}  {error or ''}")

    if not collected:
        sys.exit("Không nguồn nào trả về tin, giữ nguyên dữ liệu cũ.")

    previous = [date for date in edition_dates() if date < today]
    seen = {item["url"] for date in previous[:10] for item in load(date)["items"]}
    items = build_edition(collected, load(today)["items"], seen, now)
    fill_images(items)
    save(DATA / f"{today}.json", {
        "date": today,
        "updated": now.isoformat(timespec="seconds"),
        "sources": status,
        "items": items,
    })

    oldest = (now.date() - timedelta(days=KEEP_DAYS)).isoformat()
    for date in previous:
        if date < oldest:
            (DATA / f"{date}.json").unlink()
    add_to_archive(items + first_time)
    write_index()
    print(f"Số báo {today}: {len(items)} tin")

    import gold  # gold cũng dùng file này
    gold.update()


if __name__ == "__main__":
    main()
