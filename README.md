# auto-content

Một ứng dụng duy nhất cho cả quy trình video của **Hoang Tung AI**:

1. **Edit tự động** 3 file quay `intro` + `main_body` + `outro` thành một video dài 16:9 (cắt take hỏng → Claude làm đạo diễn → tách nền studio, head text, logo, motion graphics, phụ đề → render và tự kiểm tra).
2. **Tạo shorts 9:16** từ nội dung gốc (Claude chọn đoạn hay, cấu hình được số lượng và thời lượng), edit cùng phong cách video dài.
3. **Viết thông tin đăng bài** khớp nội dung từng video: YouTube title / description / tags, caption TikTok, Facebook Reels, Instagram Reels.
4. **Đăng đa nền tảng theo lịch**: YouTube, TikTok, Facebook, Instagram.

Gộp từ hai dự án `auto-edit-long` (pipeline edit) và `auto-post` (đăng bài). Không dùng database — dữ liệu bài đăng nằm trong file Excel `data/content.xlsx`.

## Cài đặt (macOS Apple Silicon)

```bash
brew install ffmpeg node
npm_config_cache="$PWD/.npm-cache" npm install      # Next.js + HyperFrames
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cp .env.example .env                                  # rồi điền key các nền tảng
```

Cần thêm lệnh `claude` (Claude Code) đã đăng nhập — dùng làm đạo diễn, chọn short và viết metadata. Không có `claude` thì app dùng bộ luật dự phòng đơn giản.

- Whisper `mlx-community/whisper-large-v3-turbo` và Robust Video Matting tự tải ở lần chạy đầu.
- Nếu `npm install` lỗi quyền cache thì giữ `npm_config_cache="$PWD/.npm-cache"` như trên.

## Chạy

```bash
npm run dev     # http://localhost:3000
```

### Tab ① Pipeline edit

- Bỏ video vào `input/` với tên `intro.*`, `main_body.*`, `outro.*` (MOV/MP4…, thiếu phần nào thì bỏ qua phần đó).
- Bật/tắt **Tạo thêm shorts**, chọn số lượng và thời lượng (tối đa 90 giây — giới hạn Facebook Reels).
- Bấm **Chạy edit tự động**. Bảng tiến trình hiện từng bước của từng phần, thời gian chạy, log chi tiết.
- Pipeline chạy nền (đóng trình duyệt không sao). Lỗi giữa chừng → **Chạy tiếp** làm tiếp từ bước dang dở, không làm lại từ đầu.

Chạy bằng dòng lệnh cũng được:

```bash
.venv/bin/python -m autoedit pipeline --run thu-nghiem --shorts 3 --short-min 30 --short-max 60
.venv/bin/python -m autoedit pipeline --run thu-nghiem --resume
```

### Tab ② Video & đăng bài

- **Kết nối**: YouTube và TikTok bấm *Kết nối* (OAuth, token lưu ở `data/*-token.json`). Facebook và Instagram dùng Page token trong `.env`, bấm *Kiểm tra* để xác nhận.
- Mỗi video (bản dài + từng short) có trình xem trước và 4 khung nền tảng: sửa title / description / tags / caption trực tiếp, tự lưu vào Excel.
- Chọn **lịch đăng** riêng từng nền tảng hoặc một giờ cho cả 4, rồi bấm **Lên lịch** (để trống = đăng ngay).
- **Tạo lại metadata bằng Claude** viết lại toàn bộ nội dung cho các bài còn ở trạng thái Nháp.

| Nền tảng | Hẹn giờ | Cách app đăng |
| --- | --- | --- |
| YouTube | Có (`publishAt`) | Upload ngay ở chế độ riêng tư, YouTube tự công khai đúng giờ |
| Facebook | Có (`scheduled_publish_time`) | Short → Reels, video dài → video Page; Facebook giữ lịch (≥ 10 phút) |
| TikTok | **Không** | Bộ lập lịch trong server đăng khi tới giờ. Chế độ `inbox`: video vào Hộp thư, tự dán caption & bấm đăng trong app |
| Instagram | **Không** | Bộ lập lịch trong server đăng Reels khi tới giờ |

Vì TikTok và Instagram không có API hẹn giờ, **server phải đang chạy** lúc tới giờ đăng. YouTube và Facebook thì không cần.

Trạng thái mỗi bài: `draft` (nháp) → `todo` (chờ đăng) → `inprogress` → `done` | `error` (lý do ở cột Note).

## Cấu trúc

```
autoedit/            Pipeline Python
  pipeline.py        Điều phối intro/main/outro → video dài → shorts → metadata, ghi work/<run>/status.json
  transcribe.py      mlx-whisper, timestamp từng từ + glossary.json
  cut.py             từ đệm, câu nói lại, khoảng lặng → cut_list.json; cắt bằng FFmpeg
  plan.py            Claude đạo diễn → edit_plan.json, kiểm luật (dài 16:9 và dọc 9:16)
  matte.py           Robust Video Matting → person.webm + matte.mp4
  layout.py          bố trí head text theo mặt nạ người
  compose.py, mg.py  project HyperFrames (nền, head text, người, logo, motion graphics, phụ đề)
  render.py          render, -14 LUFS, tự kiểm tra và tự sửa
  shorts.py          Claude chọn đoạn short, cắt từ file gốc 4K, crop 9:16 theo vị trí người
  metadata.py        Claude viết title/description/tags/caption, code kiểm giới hạn ký tự
src/                 Ứng dụng Next.js
  components/        PipelineTab, PublishTab
  lib/               excel, pipeline, importer, publisher (bộ lập lịch), youtube, tiktok, facebook, instagram
  app/api/           pipeline · posts · publish · connections · metadata · media · youtube/tiktok OAuth
media/               font (OFL), ảnh nền studio, âm thanh, logo chính thức
glossary.json        sửa từ Whisper hay nghe sai
tools.json           công cụ có logo
input/  output/  work/  data/    video gốc · video đã edit · file trung gian · Excel + token (không commit)
```

## File dữ liệu

`data/content.xlsx`, sheet `Posts` — mỗi dòng là một video trên một nền tảng:

| Cột | Ý nghĩa |
| --- | --- |
| ID, Run, Item, Kind | Mã dòng, lượt chạy, `long` / `short_01`…, loại video |
| Platform | `youtube` · `tiktok` · `facebook` · `instagram` |
| Title, Description, Tags | Title + tags chỉ dùng cho YouTube; Description là mô tả YouTube hoặc caption các nền tảng khác |
| Video | Đường dẫn trong `output/`, ví dụ `20261204-0940/long.mp4` |
| Scheduled Date | `YYYY-MM-DD HH:mm` giờ máy, trống = đăng ngay |
| Status, Post ID, Note | Trạng thái, id trả về từ nền tảng, ghi chú / lỗi |

Có thể mở file bằng Excel/Numbers để xem; app đọc cột theo tên header.

## Về Hoang Tung AI

Kênh YouTube Hoàng Tùng AI chia sẻ cách dùng AI, Claude Code và Vibe Coding để tự động hoá công việc. GitHub: [github.com/hoangtungai](https://github.com/hoangtungai)
