"""Đọc một trang bài viết ở trang nguồn, trả về nội dung để hiển thị ngay trong web này.

Kết quả là các khối dữ liệu (đoạn văn, ảnh, bảng…), không phải HTML, nên mã lạ ở trang nguồn không thể chạy ở đây.
Chỉ lấy toàn văn ở nguồn ghi rõ là cho phép phát hành lại kèm tên nguồn (câu này nằm ở chân trang của họ).
Nguồn khác chỉ có phần giới thiệu và link tới bản gốc.
"""
import re
from enum import StrEnum
from html.parser import HTMLParser
from urllib.parse import urlsplit

import collect as c

# Tên miền được lấy toàn văn, kèm cách ghi nguồn mà chính trang đó yêu cầu.
CREDITS = {
    "baochinhphu.vn": "Báo Điện tử Chính phủ (baochinhphu.vn)",
    "xaydungchinhsach.chinhphu.vn": "Báo Điện tử Chính phủ, chuyên trang Xây dựng chính sách (www.chinhphu.vn)",
    "vanban.chinhphu.vn": "Cục Thông tin và Truyền thông Chính phủ (www.chinhphu.vn)",
    "mst.gov.vn": "Bộ Khoa học và Công nghệ (https://mst.gov.vn)",
    "www.nso.gov.vn": "Trang Thông tin điện tử Cục Thống kê (www.gso.gov.vn)",
}
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"}
SKIP = {"script", "style", "noscript", "iframe", "form", "button", "svg", "video", "audio", "select", "template"}
HEADINGS = {"h1", "h2", "h3", "h4", "h5", "h6"}
BLOCKS = HEADINGS | {"p", "div", "table", "ul", "ol", "li", "figure", "figcaption", "blockquote", "section", "article", "tr", "td", "th"}
SKIP_TYPES = re.compile(r"Related|Video|Audio|Survey|Vote|Embed", re.I)
SKIP_CLASSES = re.compile(r"related|breadcrumb|social|share|sharedaddy|detail-tag|document-type-news|post-taxonomy", re.I)
CAPTION = re.compile(r"caption", re.I)
MAX_HEADING = 160
DOCUMENT_FILES = re.compile(r"\.(pdf|docx?|xlsx?|zip|rar)$", re.I)


class Block(StrEnum):
    TEXT = "text"
    HEADING = "heading"
    QUOTE = "quote"
    ITEM = "item"
    IMAGE = "image"
    TABLE = "table"
    FILE = "file"


class Node:
    def __init__(self, tag, attrs=()):
        self.tag = tag
        self.attrs = {key: value or "" for key, value in attrs}
        self.children = []

    @property
    def classes(self):
        return self.attrs.get("class", "").split()

    def walk(self):
        yield self
        for child in self.children:
            if isinstance(child, Node):
                yield from child.walk()

    def text(self):
        parts = []
        for child in self.children:
            if isinstance(child, str):
                parts.append(re.sub(r"\s+", " ", child))
            elif child.tag == "br":
                parts.append("\n")
            elif child.tag not in SKIP:
                parts.append(f" {child.text()} " if child.tag in BLOCKS else child.text())
        return "".join(parts)


class Tree(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("root")
        self.stack = [self.root]

    def handle_starttag(self, tag, attrs):
        if tag in BLOCKS and self.stack[-1].tag == "p":  # thẻ p được phép không đóng
            self.stack.pop()
        node = Node(tag, attrs)
        self.stack[-1].children.append(node)
        if tag not in VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.stack[-1].children.append(Node(tag, attrs))

    def handle_endtag(self, tag):
        for depth in range(len(self.stack) - 1, 0, -1):
            if self.stack[depth].tag == tag:
                del self.stack[depth:]
                return

    def handle_data(self, data):
        self.stack[-1].children.append(data)


def parse(page):
    tree = Tree()
    tree.feed(page)
    tree.close()
    return tree.root


def lines(text):
    return [line for line in (re.sub(r"\s+", " ", part).strip() for part in text.split("\n")) if line]


def one_line(node):
    return " ".join(lines(node.text()))


def image_url(node, base):
    for name in ("data-original", "data-orig-src", "data-src", "src"):
        url = c.safe_url(node.attrs.get(name), base) if node.attrs.get(name) else None
        if url:
            return url
    return None


def is_bold(node):
    """Cả đoạn in đậm thường là tiêu đề nhỏ."""
    children = [child for child in node.children if not isinstance(child, str) or child.strip()]
    return len(children) == 1 and isinstance(children[0], Node) and (
        children[0].tag in ("b", "strong") or children[0].tag in ("span", "em", "i") and is_bold(children[0]))


def table_rows(node):
    rows = []
    for row in node.walk():
        if row.tag != "tr":
            continue
        cells = []
        for cell in row.children:
            if isinstance(cell, Node) and cell.tag in ("td", "th"):
                value = {"text": one_line(cell)}
                for name in ("colspan", "rowspan"):
                    size = cell.attrs.get(name, "")
                    if size.isdecimal() and 1 < int(size) <= 100:
                        value[name] = int(size)
                cells.append(value)
        if any(cell["text"] for cell in cells):
            rows.append(cells)
    return rows


class Extractor:
    def __init__(self, base):
        self.base = base
        self.blocks = []
        self.inline = []

    def add_text(self, kind, text):
        self.blocks += [{"type": kind, "text": line} for line in lines(text)]

    def flush(self):
        text, self.inline = "".join(self.inline), []
        self.add_text(Block.TEXT, text)

    def add_image(self, node):
        url = image_url(node, self.base)
        if url and "/tin-khac" not in url and not any(block.get("url") == url for block in self.blocks):
            self.blocks.append({"type": Block.IMAGE, "url": url})

    def visit(self, node, kind=Block.TEXT):
        tag = node.tag
        if tag in SKIP or SKIP_TYPES.search(node.attrs.get("type", "")) or SKIP_CLASSES.search(node.attrs.get("class", "")):
            return
        if tag == "img":
            self.flush()
            return self.add_image(node)
        if tag == "figcaption" or CAPTION.search(node.attrs.get("class", "")) and not self.has(node, "img"):
            self.flush()
            caption = one_line(node)
            if caption and self.blocks and self.blocks[-1]["type"] == Block.IMAGE:
                self.blocks[-1]["caption"] = caption
            elif caption:
                self.add_text(Block.TEXT, caption)
            return None
        if tag == "table" and not self.has(node, "img"):
            self.flush()
            rows = table_rows(node)
            if max(map(len, rows), default=0) > 1:
                self.blocks.append({"type": Block.TABLE, "rows": rows})
                return None
        if tag == "blockquote" or node.attrs.get("type", "").lower() in ("quote", "content", "wrapnote"):
            kind = Block.QUOTE
        elif tag == "li":
            kind = Block.ITEM
        leaf = tag in BLOCKS and not any(child.tag in BLOCKS | {"img"} for child in node.walk() if child is not node)
        if leaf:
            self.flush()
            text = one_line(node)
            if tag in HEADINGS or tag == "p" and kind == Block.TEXT and is_bold(node) and len(text) <= MAX_HEADING:
                return self.add_text(Block.HEADING, text)
            return self.add_text(kind, node.text())
        if tag in BLOCKS:
            self.flush()
        for child in node.children:
            if isinstance(child, str):
                self.inline.append(re.sub(r"\s+", " ", child))
            elif child.tag == "br":
                self.inline.append("\n")
            elif child.tag in BLOCKS | SKIP or self.has(child, *BLOCKS, "img"):
                self.visit(child, kind)
            else:
                self.inline.append(child.text())
        if tag in BLOCKS:
            self.flush()
        return None

    @staticmethod
    def has(node, *tags):
        return any(child.tag in tags for child in node.walk())


def find(root, test):
    return next((node for node in root.walk() if test(node)), None)


def meta(root, name):
    node = find(root, lambda item: item.tag == "meta" and name in (item.attrs.get("property"), item.attrs.get("name")))
    return node.attrs.get("content", "").strip() if node else ""


def official_document(root, base):
    """Trang một văn bản: bảng thông tin và các file đính kèm."""
    box = find(root, lambda node: "Content" in node.classes and Extractor.has(node, "table"))
    if box is None:
        return []
    rows = [row for row in table_rows(box) if not row[0]["text"].startswith("Tài liệu đính kèm")]
    files = {}
    for link in box.walk():
        url = c.safe_url(link.attrs.get("href"), base) if link.tag == "a" else None
        if url and DOCUMENT_FILES.search(urlsplit(url).path):
            files.setdefault(url, one_line(link) or "Tải văn bản")
    return ([{"type": Block.TABLE, "rows": rows}] if rows else []) + [
        {"type": Block.FILE, "url": url, "text": name} for url, name in files.items()]


def credit(url):
    return CREDITS.get(urlsplit(url).hostname)


def extract(page, url):
    """Trả về {"summary", "image", "full", "blocks"}. `full` sai nghĩa là chỉ có phần giới thiệu."""
    root = parse(page)
    sapo = find(root, lambda node: node.attrs.get("data-role") == "sapo" or "detail-sapo" in node.classes)
    summary = one_line(sapo) if sapo else ""
    summary = c.shorten(summary or c.clean(meta(root, "og:description")), 1000)
    result = {"summary": summary, "image": c.safe_url(meta(root, "og:image")), "full": False, "blocks": []}
    if not credit(url):
        return result
    if urlsplit(url).hostname == "vanban.chinhphu.vn":
        blocks = official_document(root, url)
        result.update(summary="", image=None)
    else:
        body = find(root, lambda node: node.tag == "div" and (
            node.attrs.get("data-role") == "content" and "detail-content" in node.classes or "afcbc-body" in node.classes
            or "post-content" in node.classes)) or find(root, lambda node: "list__radio-detail-content" in node.classes)
        extractor = Extractor(url)
        if body:
            extractor.visit(body)
            extractor.flush()
        blocks = extractor.blocks
        if urlsplit(url).hostname == "www.nso.gov.vn":  # og:image ở đây là biểu tượng chung của trang
            result["image"] = next((block["url"] for block in blocks if block["type"] == Block.IMAGE), None)
        title = c.clean(meta(root, "og:title"))
        while blocks and title and blocks[0].get("text") == title:
            blocks.pop(0)
        # Trang không có đoạn mở đầu riêng thì og:description chính là đoạn đầu của bài.
        first = next((block["text"] for block in blocks if block["type"] == Block.TEXT), "")
        if summary and first[:60] == summary[:60]:
            result["summary"] = ""
    result.update(blocks=blocks, full=bool(blocks))
    return result


def read(url):
    return extract(c.fetch(url).decode("utf-8", "replace"), url)
