"""Lấy lịch sử tin về site/data/archive. Chạy một lần: python3 backfill.py [số năm] [tên việc...]

Tên việc: xem biến jobs ở hàm main. Không ghi tên thì chạy tất cả.

Chạy lại được: trang đã tải nằm trong .cache nên không tải lại.
"""
import hashlib
import html
import json
import re
import sys
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path

import collect as c

CACHE = Path(__file__).parent / ".cache"
WORKERS = 4  # số kết nối đồng thời tới mỗi trang
MAX_PAGES = 3000
NOW = datetime.now(c.VN)
SINCE = NOW - timedelta(days=365.25 * float(sys.argv[1] if len(sys.argv) > 1 else 5))
failures = []
lock = threading.Lock()


def get(url):
    path = CACHE / hashlib.sha1(url.encode()).hexdigest()
    if path.exists():
        return path.read_text("utf-8")
    try:
        text = c.fetch(url).decode("utf-8", "replace")
    except Exception as error:
        with lock:
            failures.append(f"{url}: {error}")
        return ""
    path.write_text(text, "utf-8")
    return text


def make(title, url, published, source, topic, code=None):
    return {"title": title, "url": url, "published": published.isoformat(), "source": source, "topic": topic, "code": code}


def sitemap(host, source, topic):
    """Sitemap chia theo từng 5 ngày. Tin không có tiêu đề trong sitemap bị bỏ qua."""
    index = c.fetch(f"https://{host}/sitemaps/index.rss").decode("utf-8", "replace")
    urls = [url for url, year, month in re.findall(r"<loc>([^<]*/sitemaps-(\d{4})-(\d+)-[^<]*)</loc>", index)
            if (int(year), int(month)) >= (SINCE.year, SINCE.month)]
    items, untitled = [], 0
    with ThreadPoolExecutor(WORKERS) as pool:
        for text in pool.map(get, urls):
            for entry in text.split("<url>")[1:]:
                link = re.search(r"<loc>([^<]*)</loc>", entry)
                date = re.search(r"<lastmod>([^<]*)</lastmod>", entry)
                title = re.search(r"<image:title>(.*?)</image:title>", entry, re.S)
                if not (link and date):
                    continue
                name = c.clean(re.sub(r"<!\[CDATA\[|\]\]>", "", html.unescape(title[1]))) if title else ""
                if not name:
                    untitled += 1
                    continue
                items.append(make(name, c.safe_url(link[1]), datetime.fromisoformat(date[1]), source, topic))
    print(f"{source}: {len(urls)} sitemap, {len(items)} tin, {untitled} tin thiếu tiêu đề", flush=True)
    return items


def timeline(host, zone, source, topic):
    """Danh sách theo chuyên mục, lật trang tới khi quá mốc thời gian."""
    items = []
    with ThreadPoolExecutor(WORKERS) as pool:
        for start in range(1, MAX_PAGES, WORKERS * 4):
            pages = range(start, start + WORKERS * 4)
            batch = []
            for text in pool.map(get, [f"https://{host}/timelinelist/{zone}/{page}.htm" for page in pages]):
                for entry in re.split(r'class="box-(?:stream|category)-item\b', text)[1:]:
                    link = re.search(r'data-type="?title\b[^>]*?href="?([^"\s>]+)[^>]*?title="([^"]*)"', entry, re.S)
                    date = re.search(r'title="(\d+/\d+/\d{4} [\d:]+(?: [AP]M)?)"', entry)
                    if link and date:
                        batch.append(make(c.clean(link[2]), c.safe_url(link[1], f"https://{host}/"), c.parse_date(date[1]), source, topic))
            items += batch
            if not batch or min(item["published"] for item in batch) < SINCE.isoformat():
                break
    print(f"{source} / {topic}: {len(items)} tin", flush=True)
    return items


def statistics():
    items = []
    for page in range(1, 200):
        text = get(f"https://www.nso.gov.vn/wp-json/wp/v2/posts?per_page=100&page={page}&after={SINCE:%Y-%m-%dT%H:%M:%S}&_fields=date,link,title")
        rows = json.loads(text or "[]")
        items += [make(c.clean(row["title"]["rendered"]), c.safe_url(row["link"]),
                       datetime.fromisoformat(row["date"]).replace(tzinfo=c.VN), "Cục Thống kê", "Thống kê") for row in rows]
        if len(rows) < 100:
            break
    print(f"Cục Thống kê: {len(items)} tin", flush=True)
    return items


def documents(classid):
    """Trang văn bản dùng ASP.NET nên phải gửi lại form. Mỗi lần tìm trả về tối đa 500 văn bản,
    vì vậy tìm theo từng năm và từng lĩnh vực."""
    url = f"https://vanban.chinhphu.vn/he-thong-van-ban?classid={classid}&mode=1"
    source = {"url": url}
    grid = "ctrl_191017_163"
    limit = 500

    def fields(page):
        found = {}
        for tag in re.findall(r"<input\b[^>]*>", page):
            name, value = re.search(r'name="([^"]+)"', tag), re.search(r'value="([^"]*)"', tag)
            if name and 'type="hidden"' in tag:
                found[html.unescape(name[1])] = html.unescape(value[1]) if value else ""
        return found

    def post(data):
        body = urllib.parse.urlencode(data).encode()
        for attempt in range(3):
            try:
                request = urllib.request.Request(url, body, {"User-Agent": c.USER_AGENT})
                with urllib.request.urlopen(request, timeout=40) as response:
                    return response.read().decode("utf-8", "replace")
            except OSError as error:
                if attempt == 2:
                    raise
                # 429 là trang yêu cầu chậm lại: chờ đúng thời gian trang báo, mặc định 60 giây.
                wait = error.headers.get("Retry-After", "") if getattr(error, "code", 0) == 429 else "5"
                time.sleep(int(wait) if wait.isdigit() else 60)

    first = c.fetch(url).decode("utf-8", "replace")
    options = re.search(r'<select name="[^"]*drdDocCategory".*?</select>', first, re.S)[0]
    areas = re.findall(r'<option[^>]*value="(\d+)"', options)

    def search(query):
        year, area, hidden = query
        name = f"văn bản loại {classid}, năm {year}, lĩnh vực {area}"
        rows, total, number = {}, 0, 1
        chosen = {f"{grid}$drdDocYear": year, f"{grid}$drdRecordPerPage": limit,
                  f"{grid}$drdDocCategory": area, f"{grid}$drdDocOrg": 0, f"{grid}$txtSearchKeyword": ""}
        try:
            page = post({**hidden, **chosen, f"{grid}$btnSearch": "Tìm kiếm"})
            while True:
                before = len(rows)
                rows.update((item["url"], item) for item in c.parse_documents(page.encode(), source))
                count = re.search(r"\d+ - \d+\s*\|\s*(\d+)", re.sub(r"<[^>]+>", " ", page))
                total = max(total, int(count[1]) if count else 0)
                if len(rows) >= total or len(rows) == before:
                    break
                number += 1
                page = post({**fields(page), **chosen, "__EVENTTARGET": f"{grid}$grvDocument", "__EVENTARGUMENT": f"Page${number}"})
        except Exception as error:
            with lock:
                failures.append(f"{name}: {error}")
        if len(rows) < total or (area != "0" and total >= limit):
            with lock:
                failures.append(f"{name}: lấy {len(rows)}/{total}, có thể còn thiếu")
        return year, rows

    found, by_year = {}, {}
    for year in range(SINCE.year, NOW.year + 1):
        hidden = fields(c.fetch(url).decode("utf-8", "replace"))  # form hết hạn sau một thời gian
        with ThreadPoolExecutor(2) as pool:
            for _, rows in pool.map(search, [(year, area, hidden) for area in areas]):
                found.update(rows)
                by_year.setdefault(year, set()).update(rows)
        print(f"Văn bản loại {classid}, năm {year}: {len(by_year[year])}", flush=True)
    return [{**row, "source": "Hệ thống văn bản Chính phủ", "topic": "Văn bản mới"} for row in found.values()]


def main():
    CACHE.mkdir(exist_ok=True)
    paper = "Báo Chính phủ"
    jobs = {
        "baochinhphu": lambda: sitemap("baochinhphu.vn", paper, c.OTHER_TOPIC),
        "chinhsach": lambda: sitemap("xaydungchinhsach.chinhphu.vn", "Xây dựng chính sách", "Chính sách"),
        "thongke": statistics,
        "vanban": lambda: documents(1) + documents(2),  # tuần tự, trang này giới hạn tốc độ
        "yte": lambda: timeline("suckhoedoisong.vn", 1691474, "Sức khỏe và Đời sống (Bộ Y tế)", "Y tế"),
        "chuyenmuc": lambda: [item for zone, topic in ((1023, "Chỉ đạo điều hành"), (102442, "Chính trị"), (1027, "Kinh tế"), (102449, "Xã hội"))
                 for item in timeline("baochinhphu.vn", zone, paper, topic)],
    }
    chosen = [jobs[name] for name in sys.argv[2:] or jobs]
    collected = []
    with ThreadPoolExecutor(len(chosen)) as pool:
        for future in [pool.submit(job) for job in chosen]:
            try:
                collected += future.result()
            except Exception as error:
                failures.append(repr(error))
    # Chuyên mục cụ thể trước, "Tin khác" sau.
    collected.sort(key=lambda item: item["topic"] == c.OTHER_TOPIC)
    kept = [item for item in collected if item["url"] and SINCE.isoformat() <= item["published"] <= NOW.isoformat()]
    c.add_to_archive(kept)
    c.write_index()
    print(f"Tổng: {len({item['url'] for item in kept})} tin. Lỗi: {len(failures)}")
    print(*failures[:20], sep="\n")


if __name__ == "__main__":
    main()
