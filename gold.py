"""Giá vàng trong nước, đọc từ bảng giá công khai của từng thương hiệu. Mọi giá quy về đồng/lượng."""
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

import collect as c

FILE = c.DATA / "gold.json"
KEEP_HISTORY = 400
HISTORY_SHOP = "PNJ"  # máy chạy GitHub Actions không đọc được trang SJC, nên theo giá vàng miếng SJC do PNJ niêm yết
CHI = 10  # một lượng bằng mười chỉ
PNJ_ROWS = ("SJC", "N24K", "24K", "75", "58.5", "41")


def price_row(name, buy, sell):
    buy, sell = int(buy or 0), int(sell or 0)
    return {"name": name, "buy": buy, "sell": sell} if 0 < buy <= sell else None


def parse_time(text):
    for fmt in ("%H:%M %d/%m/%Y", "%d/%m/%Y %H:%M:%S"):
        try:
            return datetime.strptime(text.strip(), fmt).replace(tzinfo=c.VN).isoformat()
        except ValueError:
            pass
    return None


def parse_sjc(body):
    data = json.loads(body)
    rows = [price_row(row["TypeName"], row["BuyValue"], row["SellValue"]) for row in data["data"] if row["BranchName"] == "Hồ Chí Minh"]
    return data["latestDate"], rows


def parse_pnj(body):
    data = json.loads(body)
    found = {row["masp"]: row for row in data["data"]}
    unit = 1000 * CHI  # bảng gốc ghi nghìn đồng/chỉ
    return data["updateDate"], [price_row(found[code]["tensp"], int(found[code]["giamua"] or 0) * unit, int(found[code]["giaban"] or 0) * unit)
                                for code in PNJ_ROWS if code in found]


SHOPS = (
    ("SJC", "https://sjc.com.vn/gia-vang-online", "https://sjc.com.vn/GoldPrice/Services/PriceService.ashx", parse_sjc),
    ("PNJ", "https://www.pnj.com.vn/site/gia-vang", "https://edge-api.pnj.io/ecom-frontend/v1/get-gold-price?zone=00", parse_pnj),
)


def read_shop(shop):
    name, page, url, parse = shop
    try:
        time, rows = parse(c.fetch(url))
        rows = [row for row in rows if row]
        return {"name": name, "url": page, "updated": parse_time(time), "rows": rows} if rows else None
    except Exception as error:
        print(f"Không đọc được giá vàng {name}: {type(error).__name__}")
        return None


def read_prices(old):
    """Đọc giá mới. Thương hiệu nào lỗi thì giữ bảng cũ, kèm giờ cập nhật cũ của nó."""
    with ThreadPoolExecutor(max_workers=len(SHOPS)) as pool:
        found = list(pool.map(read_shop, SHOPS))
    before = {shop["name"]: shop for shop in old.get("shops", [])}
    shops = [new or before.get(shop[0]) for shop, new in zip(SHOPS, found)]
    return {"shops": [shop for shop in shops if shop], "history": old.get("history", [])}


def load():
    return json.loads(FILE.read_text("utf-8")) if FILE.exists() else {"shops": [], "history": []}


def add_history(prices):
    """Mỗi ngày nhớ giá vàng miếng SJC một lần, lần đọc sau trong ngày ghi đè lần trước."""
    shop = next((shop for shop in prices["shops"] if shop["name"] == HISTORY_SHOP and shop["updated"]), None)
    if shop:
        days = {day["date"]: day for day in prices["history"]}
        date = shop["updated"][:10]
        days[date] = {"date": date, "buy": shop["rows"][0]["buy"], "sell": shop["rows"][0]["sell"]}
        prices["history"] = [days[key] for key in sorted(days)][-KEEP_HISTORY:]
    return prices


def update():
    prices = add_history(read_prices(load()))
    if prices["shops"]:
        c.save(FILE, prices)
    print("Giá vàng:", ", ".join(f"{shop['name']} {len(shop['rows'])} loại" for shop in prices["shops"]) or "không có")
