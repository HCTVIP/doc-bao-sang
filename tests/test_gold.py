import json
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent.parent))
import gold

SJC = json.dumps({"latestDate": "13:49 25/12/2026", "data": [
    {"TypeName": "Vàng SJC 1L", "BranchName": "Hồ Chí Minh", "BuyValue": 131500000.0, "SellValue": 135500000.0},
    {"TypeName": "Vàng SJC 1L", "BranchName": "Hà Nội", "BuyValue": 1.0, "SellValue": 2.0},
    {"TypeName": "Thiếu giá bán", "BranchName": "Hồ Chí Minh", "BuyValue": 5.0, "SellValue": 0}]}).encode()
PNJ = json.dumps({"updateDate": "25/12/2026 08:43:08", "data": [
    {"masp": "SJC", "tensp": "Vàng miếng SJC 999.9", "giamua": 13150, "giaban": 13550},
    {"masp": "RAW", "tensp": "Nguyên liệu", "giamua": 11800, "giaban": ""}]}).encode()
BTMC = """<tr><th>Mua vào</th></tr><tr><td rowspan="3"><img></td><td>VÀNG MIẾNG VRTL BẢO TÍN <br/>MINH CHÂU</td><td><b>999.9</b></td><td><b>13040</b></td><td><b>13440</b></td></tr>
<tr><td>ĐỒNG XU VRTL 0.1</td><td>999.9</td><td>1304</td><td>1344</td></tr>
<tr><td>VÀNG MIẾNG SJC</td><td>999.9</td><td>13040</td><td>Liên hệ</td></tr><span>Cập nhật lúc 25/12/2026 09:16</span>""".encode()
EXPECTED = {"buy": 131500000, "sell": 135500000}


class Gold(unittest.TestCase):
    def read(self, pages, old=None):
        def fetch(url):
            page = next(body for key, body in pages.items() if key in url)
            if page is None:
                raise OSError("hỏng")
            return page

        with mock.patch.object(gold.c, "fetch", fetch), mock.patch("builtins.print"):
            return gold.read_prices(old or {})

    def test_all_shops_use_the_same_unit(self):
        sjc, pnj, btmc = self.read({"sjc.com": SJC, "pnj": PNJ, "btmc": BTMC})["shops"]
        self.assertEqual(sjc["rows"], [{"name": "Vàng SJC 1L", **EXPECTED}])
        self.assertEqual(pnj["rows"], [{"name": "Vàng miếng SJC 999.9", **EXPECTED}])
        self.assertEqual(btmc["rows"], [{"name": "Vàng miếng Rồng Thăng Long", "buy": 130400000, "sell": 134400000}])
        self.assertEqual([shop["updated"][:16] for shop in (sjc, pnj, btmc)], ["2026-12-25T13:49", "2026-12-25T08:43", "2026-12-25T09:16"])

    def test_broken_shop_keeps_old_prices(self):
        old = {"shops": [{"name": "SJC", "updated": "2026-12-24T09:00:00+07:00", "rows": []}], "history": []}
        shops = self.read({"sjc.com": None, "pnj": PNJ, "btmc": b"<html>doi giao dien</html>"}, old)["shops"]
        self.assertEqual([shop["name"] for shop in shops], ["SJC", "PNJ"])
        self.assertEqual(shops[0]["updated"][:10], "2026-12-24")

    def test_history_has_one_price_per_day(self):
        prices = self.read({"sjc.com": SJC, "pnj": PNJ, "btmc": BTMC}, {"history": [{"date": "2026-12-24", "buy": 1, "sell": 2}]})
        for _ in range(2):
            gold.add_history(prices)
        self.assertEqual(prices["history"], [{"date": "2026-12-24", "buy": 1, "sell": 2}, {"date": "2026-12-25", **EXPECTED}])
        self.assertIn("SJC", prices["shops"][1]["rows"][0]["name"])


if __name__ == "__main__":
    unittest.main()
