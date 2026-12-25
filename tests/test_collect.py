import sys
import unittest
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
import collect as c

SOURCE = {"url": "https://example.gov.vn/"}


class ParseDate(unittest.TestCase):
    def test_feed_formats(self):
        expected = datetime(2026, 12, 25, 9, 50, tzinfo=c.VN)
        for text in ("12/25/2026 9:50:00 AM", "Fri, 25 Dec 2026 09:50:00 +0700",
                     "Fri, 25 Dec 2026 09:50:00 +07", "Fri, 25 Dec 2026 02:50:00 +0000"):
            self.assertEqual(c.parse_date(text), expected, text)

    def test_document_date_is_day_first(self):
        self.assertEqual(c.parse_date("03/12/2026"), datetime(2026, 12, 3, tzinfo=c.VN))

    def test_invalid(self):
        self.assertIsNone(c.parse_date("hôm qua"))
        self.assertIsNone(c.parse_date(None))


class Parsers(unittest.TestCase):
    def test_rss_cleans_text_and_drops_unsafe_links(self):
        body = """<rss><channel>
          <item><title><![CDATA[Giá &amp; <b>thuế</b>]]></title><link>https://a.vn/1</link>
            <description>(Chinhphu.vn) - Nội dung</description><pubDate>12/25/2026 9:50:00 AM</pubDate></item>
          <item><title>Xấu</title><link>javascript:alert(1)</link><pubDate>12/25/2026 9:50:00 AM</pubDate></item>
        </channel></rss>""".encode()
        items = c.parse_rss(body, SOURCE)
        self.assertEqual([(i["title"], i["summary"]) for i in items], [("Giá & thuế", "Nội dung")])

    def test_documents(self):
        body = """<table><tr><th>Số</th></tr><tr><td><a href='/?pageid=1&docid=22'>
          <span class="code">117/2026/TT</span></a></td><td><span class="issued-date">24/12/2026</span></td>
          <td><span class="substract">Trích yếu</span></td></tr></table>""".encode()
        item, = c.parse_documents(body, SOURCE)
        self.assertEqual((item["code"], item["title"], item["url"]),
                         ("117/2026/TT", "Trích yếu", "https://example.gov.vn/?pageid=1&docid=22"))


class Edition(unittest.TestCase):
    def test_keeps_current_and_skips_seen_old_and_duplicates(self):
        now = datetime(2026, 12, 25, 6, tzinfo=c.VN)

        def item(url, hours, kind="rss"):
            return {"url": url, "type": kind, "published": (now - timedelta(hours=hours)).isoformat()}

        result = c.build_edition(
            [item("new", 1), item("new", 1), item("seen", 2), item("old", 50), item("doc", 50, "documents")],
            [item("current", 3)], {"seen"}, now)
        self.assertEqual([i["url"] for i in result], ["new", "current", "doc"])


if __name__ == "__main__":
    unittest.main()
