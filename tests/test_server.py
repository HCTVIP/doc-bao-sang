import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent.parent))
try:
    from fastapi.testclient import TestClient
    import server
except ImportError as error:
    raise unittest.SkipTest(f"Thiếu thư viện để thử API: {error}")


REFRESH = server.refresh


def row(url, title, published, topic="Kinh tế"):
    return {"url": url, "title": title, "published": f"{published}T08:00:00+07:00", "source": "S", "topic": topic}


class Api(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        folder = tempfile.TemporaryDirectory()
        cls.addClassCleanup(folder.cleanup)
        root = Path(folder.name)
        archive = root / "archive"
        archive.mkdir()
        (archive / "2024-03.json").write_text(json.dumps([
            row("https://a.vn/1", "Giá vàng tăng", "2024-03-02"), row("https://a.vn/2", "Giải thưởng Vàng", "2024-03-01", "Xã hội"),
            row("https://a.vn/4", "Trùng link", "2024-03-01")]), "utf-8")
        (archive / "2024-04.json").write_text(json.dumps([
            row("https://a.vn/3", "Luật Đất đai", "2024-04-01"), row("https://a.vn/4", "Trùng link", "2024-04-01", "Tin khác")]), "utf-8")
        (root / "2024-04-01.json").write_text(json.dumps({"date": "2024-04-01", "items": []}), "utf-8")
        for target, name, value in ((server, "DATABASE", root / "t.db"), (server.c, "ARCHIVE", archive),
                                    (server.c, "DATA", root), (server, "refresh", lambda: None)):
            patch = mock.patch.object(target, name, value)
            patch.start()
            cls.addClassCleanup(patch.stop)
        client = TestClient(server.app)
        cls.client = client.__enter__()
        cls.addClassCleanup(client.__exit__, None, None, None)

    def titles(self, **params):
        return [item["title"] for item in self.client.get("/api/articles", params=params).json()["items"]]

    def test_search_matches_whole_words_with_or_without_accents(self):
        for query in ("giá vàng", "gia vang", "giá v"):
            self.assertEqual(self.titles(q=query), ["Giá vàng tăng"], query)
        self.assertEqual(self.titles(q="dat dai"), ["Luật Đất đai"])

    def test_filters_and_paging(self):
        self.assertEqual(self.titles(topic="Xã hội"), ["Giải thưởng Vàng"])
        self.assertEqual(self.titles(**{"from": "2024-04", "q": "luật"}), ["Luật Đất đai"])
        self.assertEqual(len(self.titles(limit=1)), 1)
        self.assertEqual(self.client.get("/api/articles").json()["total"], 4)

    def test_article_reads_known_links_once(self):
        content = {"summary": "Mở đầu", "image": None, "full": True, "blocks": [{"type": "text", "text": "Nội dung"}]}
        with mock.patch.object(server.reader, "read", return_value=content) as read:
            for _ in range(2):
                found = self.client.get("/api/article", params={"url": "https://a.vn/1"}).json()
                self.assertEqual((found["title"], found["blocks"][0]["text"], found["failed"]), ("Giá vàng tăng", "Nội dung", False))
            self.assertEqual(read.call_count, 1)
            self.assertEqual(self.client.get("/api/article", params={"url": "https://evil.example/"}).status_code, 404)
            self.assertEqual(read.call_count, 1)

    def test_preview_fills_missing_image(self):
        content = {"summary": "Mở đầu", "image": "https://a.vn/anh.jpg", "full": False, "blocks": []}
        with mock.patch.object(server.reader, "read", return_value=content):
            found = self.client.get("/api/preview", params={"url": "https://a.vn/2"}).json()
        self.assertEqual(found, {"image": "https://a.vn/anh.jpg", "summary": "Mở đầu"})
        listed = self.client.get("/api/articles", params={"topic": "Xã hội"}).json()["items"][0]
        self.assertEqual(listed["image"], "https://a.vn/anh.jpg")

    def test_article_survives_broken_source(self):
        with mock.patch.object(server.reader, "read", side_effect=OSError("hỏng")):
            found = self.client.get("/api/article", params={"url": "https://a.vn/3"}).json()
        self.assertEqual((found["title"], found["full"], found["failed"]), ("Luật Đất đai", False, True))

    def test_day_range_and_groups(self):
        self.assertEqual(self.titles(**{"from": "2024-03-02", "to": "2024-03-02"}), ["Giá vàng tăng"])
        self.assertEqual(len(self.titles(to="2024-03")), 2)
        result = self.client.get("/api/articles", params={"topic": "Xã hội"}).json()
        self.assertEqual(result["total"], 1)
        self.assertEqual({group["topic"]: group["total"] for group in result["groups"]}, {"Kinh tế": 3, "Xã hội": 1})

    def test_duplicate_link_keeps_specific_topic(self):
        item, = self.client.get("/api/articles", params={"q": "trùng"}).json()["items"]
        self.assertEqual(item["topic"], "Kinh tế")

    def test_hostile_input(self):
        for query in ('" OR 1=1 --', "exact:*", "!!!", "NEAR("):
            self.assertEqual(self.client.get("/api/articles", params={"q": query}).status_code, 200, query)
        self.assertEqual(self.client.get("/api/articles", params={"from": "abc"}).status_code, 422)

    def test_editions_and_page(self):
        self.assertEqual(self.client.get("/api/editions/2024-04-01").json()["date"], "2024-04-01")
        self.assertEqual(self.client.get("/api/editions/1999-01-01").status_code, 404)
        self.assertIn('name="api"', self.client.get("/").text)

    def test_health_answers_uptime_monitor(self):
        self.assertEqual(self.client.head("/api/health").status_code, 200)
        self.assertTrue(self.client.get("/api/health").json()["ok"])

    def test_refresh_fills_missing_days(self):
        article = row("https://a.vn/9", "Tin bù", "2024-05-02")
        files = {"index.json": {"dates": ["2024-05-03", "2024-05-02"], "months": ["2024-05", "2024-04"]},
                 "2024-05-03.json": {"date": "2024-05-03", "items": []}, "2024-05-02.json": {"date": "2024-05-02", "items": []},
                 "archive/2024-05.json": [article], "archive/2024-04.json": [],
                 "gold.json": {"shops": [], "history": [{"date": "2024-05-02", "buy": 1, "sell": 2}]}}
        with (mock.patch.object(server.c, "fetch", lambda url: json.dumps(files[url.removeprefix(server.UPSTREAM + "/")])),
              mock.patch.object(server.gold, "load", lambda: {"shops": [], "history": []}),
              mock.patch.object(server, "gold_prices", server.GoldPrices())):
            REFRESH()
            with mock.patch.object(server.gold, "read_prices", lambda old: old):
                self.assertEqual(self.client.get("/api/gold").json()["history"], [{"date": "2024-05-02", "buy": 1, "sell": 2}])
        self.addCleanup(self.remove, article["url"])
        self.assertEqual(self.titles(q="tin bù"), ["Tin bù"])
        self.assertEqual(self.client.get("/api/editions/2024-05-02").status_code, 200)

    @staticmethod
    def remove(url):
        with server.connect() as db:
            db.execute("DELETE FROM articles WHERE url = ?", (url,))


if __name__ == "__main__":
    unittest.main()
