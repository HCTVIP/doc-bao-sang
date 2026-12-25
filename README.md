# Đọc báo sáng

Trang đọc tin cá nhân, tự tổng hợp mỗi sáng từ trang thông tin của cơ quan nhà nước và RSS của VnExpress, Tuổi Trẻ, Dân trí. Đây không phải trang chính thức của cơ quan nào. Bản chạy trên máy chủ mở bài ngay trong trang, có ghi nguồn; bản tĩnh trên GitHub Pages dẫn link tới bản gốc.

## Chạy trên máy

Cần Python 3.11 trở lên, không cần cài thêm thư viện.

```bash
python3 collect.py
```

```bash
python3 -m http.server 4173 --bind 127.0.0.1 --directory site
```

Mở http://localhost:4173.

## Kiểm thử

```bash
python3 -m unittest discover -s tests
```

## Lịch chạy

`.github/workflows/daily.yml` thu thập lúc 05:17 và chạy lại lúc 06:47 (giờ Việt Nam) để bù khi lượt đầu trễ hoặc có nguồn lỗi, sau đó commit dữ liệu và đăng lên GitHub Pages. Cần chọn **Settings → Pages → Source: GitHub Actions** một lần.

## Thêm nguồn

Thêm một dòng vào `sources.json`. Trang có RSS thì dùng `"type": "rss"`. Trang không có RSS cần viết thêm hàm đọc trong `PARSERS` của `collect.py`. `"limit"` là số tin mới nhất lấy mỗi lượt. Thứ tự dòng cũng là thứ tự chuyên mục trên trang.

VnExpress, Tuổi Trẻ và Dân trí cung cấp RSS miễn phí cho cá nhân và tổ chức phi lợi nhuận, và có quyền yêu cầu ngừng dùng. Muốn đặt quảng cáo hay kinh doanh trên trang này thì cần xin phép họ trước.

## Giá vàng

`gold.py` đọc bảng giá công khai của SJC, PNJ và Bảo Tín Minh Châu, quy về đồng/lượng. Máy chủ đọc lại nhiều nhất 15 phút một lần khi có người xem; lượt thu thập hằng ngày ghi giá vàng miếng SJC do PNJ niêm yết vào `site/data/gold.json` để có lịch sử theo ngày. Thương hiệu nào lỗi thì giữ giá cũ kèm giờ cũ.

Số báo được giữ 60 ngày (`KEEP_DAYS`).

## Đọc bài trong trang

`reader.py` tải trang gốc khi có người mở bài, tách thành đoạn văn, ảnh, bảng và nhớ lại tới lần khởi động sau. Chỉ lấy toàn văn ở các tên miền trong `CREDITS`, là những trang ghi rõ được phát hành lại khi nêu nguồn. Trang khác, như Sức khỏe và Đời sống, VnExpress, Tuổi Trẻ, Dân trí, chỉ có phần giới thiệu và link. Trước khi thêm tên miền vào `CREDITS`, đọc điều kiện ở chân trang của họ.

## Lưu trữ

`site/data/archive/` có mỗi tháng một file, chỉ gồm tiêu đề, ngày, nguồn, chuyên mục và link. Lượt thu thập hằng ngày tự bổ sung vào đây. Lịch sử 5 năm được lấy một lần bằng:

```bash
python3 backfill.py 5
```

Chưa có lịch sử của Bộ Khoa học và Công nghệ: sitemap của trang không kèm tiêu đề, còn các đường dẫn `/ajax/` và `/api/` bị `robots.txt` cấm. Xây dựng chính sách có dữ liệu từ tháng 6/2022.

## Backend

`server.py` (FastAPI) phục vụ cả trang web lẫn API. `python server.py` nạp `site/data` vào SQLite (chạy ở bước build). Khi chạy, cứ 30 phút máy chủ lấy số báo mới từ GitHub Pages. Tài liệu API ở `/docs`.

| Đường dẫn | Nội dung |
|---|---|
| `GET /api/articles?q=&from=2024-01-15&to=2024-12&source=&topic=&limit=&offset=` | Tìm và lọc tin; `from`, `to` nhận ngày hoặc tháng |
| `GET /api/editions/{YYYY-MM-DD}` | Một số báo |
| `GET /api/article?url=` | Nội dung một bài đã có trong dữ liệu |
| `GET /api/preview?url=` | Ảnh và trích dẫn của một tin cũ, lấy từ trang nguồn |
| `GET /api/index` | Danh sách ngày, tháng, nguồn, chuyên mục |
| `GET /api/gold` | Giá vàng từng thương hiệu và giá vàng miếng SJC theo ngày |
| `GET /api/health` | Kiểm tra hoạt động |

```bash
pip install -r requirements.txt && uvicorn server:app --port 4180
```

`render.yaml` là cấu hình triển khai trên Render.
