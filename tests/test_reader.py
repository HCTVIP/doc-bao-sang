import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
import reader
from reader import Block

URL = "https://baochinhphu.vn/bai.htm"


def page(body, head=""):
    return f'<html><head>{head}</head><body><h2 class="detail-sapo">Mở đầu</h2><div class="detail-content" data-role="content">{body}</div><p>Chân trang</p></body></html>'


def blocks(body):
    return [(str(block["type"]), block.get("text") or block.get("url")) for block in reader.extract(page(body), URL)["blocks"]]


class Reader(unittest.TestCase):
    def test_paragraphs_headings_and_line_breaks(self):
        self.assertEqual(blocks("<p><b>Mục 1</b></p><p>Một <b>đậm</b> <a href='/x'>link</a>.<p>Hai<br>Ba</p>"),
                         [("heading", "Mục 1"), ("text", "Một đậm link."), ("text", "Hai"), ("text", "Ba")])

    def test_image_takes_real_address_and_caption(self):
        body = ('<div type="Photo"><img src="data:image/gif;base64,x" data-original="https://a.vn/1.jpg">'
                '<div class="PhotoCMS_Caption"><p>Chú thích</p></div></div>')
        self.assertEqual(reader.extract(page(body), URL)["blocks"],
                         [{"type": Block.IMAGE, "url": "https://a.vn/1.jpg", "caption": "Chú thích"}])

    def test_skips_scripts_related_news_and_unsafe_images(self):
        body = ('<script>alert(1)</script><div type="RelatedOneNews"><p>Bài khác</p></div><img src="javascript:alert(1)">'
                '<p onclick="x()">Nội dung &lt;script&gt;</p>')
        self.assertEqual(blocks(body), [("text", "Nội dung <script>")])

    def test_table_keeps_merged_cells(self):
        body = '<table><tr><td colspan="2">A</td></tr><tr><td>1</td><td><p>2</p></td></tr></table>'
        self.assertEqual(reader.extract(page(body), URL)["blocks"][0]["rows"],
                         [[{"text": "A", "colspan": 2}], [{"text": "1"}, {"text": "2"}]])

    def test_source_without_permission_gives_summary_only(self):
        found = reader.extract(page("<p>Toàn văn</p>"), "https://suckhoedoisong.vn/bai.htm")
        self.assertEqual((found["summary"], found["full"], found["blocks"]), ("Mở đầu", False, []))

    def test_official_document_has_details_and_files(self):
        body = ('<div class="Content"><table><tr><td>Số ký hiệu</td><td>1/QĐ</td></tr><tr><td>Tài liệu đính kèm</td><td>'
                '<a href="https://datafiles.chinhphu.vn/a.pdf">a.pdf</a><a href="javascript:x()">Xem</a></td></tr></table></div>')
        found = reader.extract(body, "https://vanban.chinhphu.vn/?docid=1")
        self.assertEqual([block["type"] for block in found["blocks"]], [Block.TABLE, Block.FILE])
        self.assertEqual(found["blocks"][0]["rows"], [[{"text": "Số ký hiệu"}, {"text": "1/QĐ"}]])


if __name__ == "__main__":
    unittest.main()
