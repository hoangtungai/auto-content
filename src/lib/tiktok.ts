/**
 * TikTok Content Posting API.
 *
 * Mirrors the shape of facebook.ts (publishVideo ≈ publishPost) so the route
 * handlers stay symmetric — but the semantics differ in one important way:
 *
 *   Facebook takes scheduled_publish_time and does the waiting itself.
 *   TikTok has NO scheduling field at all. Calling this uploads the video now.
 *
 * Scheduling therefore lives on our side: /api/tiktok-post with mode "due"
 * only picks rows whose Scheduled Date has already arrived, and the cron job in
 * scripts/tiktok-cron.mjs is what makes that happen on time.
 */
import fs from "node:fs/promises";

import { resolveVideoPath, videoMimeTypeFor } from "./paths";
import { getAccessToken, isConfigured as isAuthConfigured } from "./tiktok-auth";
import type { Post } from "./types";

/** Override to point at a mock server during testing. */
const API_HOST =
  process.env.TIKTOK_API_BASE_URL?.trim().replace(/\/$/, "") ||
  "https://open.tiktokapis.com";

/**
 * "direct" publishes straight to the profile (scope video.publish).
 * "inbox" drops the video into the creator's TikTok drafts to publish by hand
 * (scope video.upload) — easier to get approved for an unaudited app.
 */
const POST_MODE = process.env.TIKTOK_POST_MODE?.trim().toLowerCase() === "inbox"
  ? "inbox"
  : "direct";

/**
 * Sandbox / unaudited apps are forced to private viewing by TikTok regardless
 * of what we send, so SELF_ONLY is the honest default. Switch to
 * PUBLIC_TO_EVERYONE once the app passes audit.
 */
const PRIVACY_LEVEL =
  process.env.TIKTOK_PRIVACY_LEVEL?.trim() || "SELF_ONLY";

/** TikTok caps the caption at 2200 UTF-16 runes. */
const MAX_CAPTION = 2200;

/** Chunk rules: min 5MB, max 64MB, max 1000 chunks; last chunk carries the remainder. */
const MIN_CHUNK_BYTES = 5 * 1024 * 1024;
const CHUNK_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 4 * 1024 * 1024 * 1024;

/**
 * How long to watch the post-processing status before giving up on a verdict.
 * Measured against the real API: a 40MB / 3-chunk upload sat in
 * PROCESSING_UPLOAD for ~33s before flipping to SEND_TO_USER_INBOX, so a short
 * window would always time out and mark the row `done` without ever seeing a
 * verdict. 30 × 3s ≈ 90s leaves headroom for bigger files.
 */
const STATUS_POLL_ATTEMPTS = 30;
const STATUS_POLL_DELAY_MS = 3000;

export class TikTokError extends Error {}

export function getPostMode(): "direct" | "inbox" {
  return POST_MODE;
}

export function isConfigured(): boolean {
  return isAuthConfigured();
}

/**
 * The caption sent to TikTok. Unlike Facebook's composeMessage() — which
 * deliberately drops Title — TikTok has a single text field and the spec asks
 * for both Title and Description to go out as the video's information.
 */
export function composeCaption(post: Post): string {
  const title = post.title.trim();
  const description = post.description.trim();
  const caption = [title, description].filter(Boolean).join("\n\n");
  return caption.length > MAX_CAPTION ? caption.slice(0, MAX_CAPTION) : caption;
}

type TikTokEnvelope<T> = T & {
  error?: { code?: string; message?: string; log_id?: string };
};

/**
 * Actionable guidance for TikTok error codes whose own message says nothing
 * about how to fix the problem. The raw code is still shown, so anything not
 * listed here stays debuggable.
 */
const ERROR_HINTS: Record<string, string> = {
  unaudited_client_can_only_post_to_private_accounts:
    'App chưa qua audit chỉ đăng thẳng được lên tài khoản ĐỂ RIÊNG TƯ. ' +
    "Hai cách sửa: (1) đặt TIKTOK_POST_MODE=inbox trong .env để đẩy video vào mục nháp " +
    "rồi tự bấm đăng trong app TikTok — không cần đổi gì trên tài khoản; " +
    "hoặc (2) chuyển tài khoản TikTok sang chế độ riêng tư " +
    "(Cài đặt → Quyền riêng tư → Tài khoản riêng tư).",
  privacy_level_option_mismatch:
    "TIKTOK_PRIVACY_LEVEL không nằm trong các mức tài khoản này cho phép.",
  spam_risk_too_many_posts: "Tài khoản đã đăng quá nhiều video hôm nay. Thử lại sau.",
  // Verified the hard way: this counts shares SENT in the last 24h, not shares
  // currently sitting in the inbox. Deleting the notifications in the TikTok app
  // does not free a slot — only the passage of 24h does.
  spam_risk_too_many_pending_share:
    "Đã gửi quá 5 video vào Hộp thư TikTok trong 24 giờ qua (giới hạn của TikTok). " +
    "Xoá video trong app KHÔNG giải phóng lượt — phải chờ đủ 24 giờ tính từ các lượt gửi " +
    "sớm nhất. Muốn đăng ngay thì chuyển tài khoản TikTok sang riêng tư rồi đặt " +
    "TIKTOK_POST_MODE=direct để không đi qua Hộp thư nữa.",
  spam_risk_user_banned_from_posting: "Tài khoản đang bị TikTok chặn đăng bài.",
  reached_active_user_cap:
    "App sandbox đã đạt giới hạn số người dùng. Thêm tài khoản vào Target Users trong TikTok console.",
  access_token_invalid:
    "Access token không hợp lệ hoặc đã bị thu hồi. Mở /api/tiktok/auth để cấp quyền lại.",
  scope_not_authorized:
    "Tài khoản chưa cấp đủ quyền. Mở /api/tiktok/auth và chấp nhận toàn bộ quyền được hỏi.",
  rate_limit_exceeded: "Vượt giới hạn gọi API (6 request/phút). Chờ một lát rồi thử lại.",
};

/** Turns a TikTok error envelope into a readable message. */
function describeError(
  body: TikTokEnvelope<unknown> | null,
  response: Response,
): string {
  const err = body?.error;
  if (err && err.code && err.code !== "ok") {
    const hint = ERROR_HINTS[err.code];
    if (hint) return `${hint} (${err.code})`;

    const parts = [err.message || err.code];
    if (err.message && err.code) parts.push(`(${err.code})`);
    return parts.join(" ");
  }
  return `HTTP ${response.status}`;
}

async function callApi<T>(
  pathname: string,
  accessToken: string,
  payload: unknown,
): Promise<T> {
  const response = await fetch(`${API_HOST}${pathname}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
    },
    body: JSON.stringify(payload),
  });

  let body: TikTokEnvelope<{ data?: T }> | null = null;
  try {
    body = (await response.json()) as TikTokEnvelope<{ data?: T }>;
  } catch {
    // Non-JSON body — fall through to the status line.
  }

  // TikTok returns HTTP 200 with error.code != "ok" for most failures, so both
  // conditions have to be checked.
  if (!response.ok || (body?.error?.code && body.error.code !== "ok")) {
    throw new TikTokError(describeError(body, response));
  }
  if (!body || body.data === undefined) {
    throw new TikTokError("TikTok trả về phản hồi rỗng.");
  }
  return body.data;
}

/**
 * Splits a file into chunks that satisfy TikTok's rules.
 * A file under the 5MB minimum must be sent whole, as a single chunk.
 */
export function planChunks(size: number): { chunkSize: number; count: number } {
  if (size < MIN_CHUNK_BYTES) return { chunkSize: size, count: 1 };
  // Deliberately floors: the trailing bytes ride along on the final chunk,
  // which TikTok allows to grow up to 128MB.
  const count = Math.floor(size / CHUNK_BYTES);
  return count < 1
    ? { chunkSize: size, count: 1 }
    : { chunkSize: CHUNK_BYTES, count };
}

/**
 * Uploads the file to the URL returned by init, one chunk at a time.
 * Chunks are read through a file handle rather than loaded up front — TikTok
 * accepts videos up to 4GB and we must not hold that in memory.
 */
async function uploadChunks(
  uploadUrl: string,
  filePath: string,
  fileName: string,
  size: number,
): Promise<void> {
  const { chunkSize, count } = planChunks(size);
  const contentType = videoMimeTypeFor(fileName);
  const handle = await fs.open(filePath, "r");

  try {
    for (let index = 0; index < count; index++) {
      const start = index * chunkSize;
      // The final chunk absorbs whatever is left over.
      const end = index === count - 1 ? size - 1 : start + chunkSize - 1;
      const length = end - start + 1;

      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, start);

      const response = await fetch(uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Type": contentType,
          "Content-Length": String(length),
          "Content-Range": `bytes ${start}-${end}/${size}`,
        },
        body: new Uint8Array(buffer),
      });

      if (!response.ok) {
        throw new TikTokError(
          `Upload video thất bại ở phần ${index + 1}/${count} (HTTP ${response.status}).`,
        );
      }
    }
  } finally {
    await handle.close();
  }
}

/**
 * Polls the publish status. init returning "ok" only means TikTok accepted the
 * upload — transcoding or policy checks can still reject it afterwards, and we
 * would otherwise mark the row `done` for a video that never appeared.
 *
 * A verdict that has not arrived within the polling window is not treated as a
 * failure: the upload did happen, TikTok is just still working on it.
 */
async function confirmPublish(accessToken: string, publishId: string): Promise<void> {
  for (let attempt = 0; attempt < STATUS_POLL_ATTEMPTS; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, STATUS_POLL_DELAY_MS));

    let data: { status?: string; fail_reason?: string };
    try {
      data = await callApi<{ status?: string; fail_reason?: string }>(
        "/v2/post/publish/status/fetch/",
        accessToken,
        { publish_id: publishId },
      );
    } catch {
      // A transient status-check failure says nothing about the upload itself.
      continue;
    }

    if (data.status === "FAILED") {
      throw new TikTokError(
        `TikTok từ chối video: ${data.fail_reason || "không rõ lý do"}.`,
      );
    }
    if (data.status === "PUBLISH_COMPLETE" || data.status === "SEND_TO_USER_INBOX") {
      return;
    }
  }
}

/**
 * Uploads one row's video to TikTok and returns the publish_id.
 *
 * NOTE: this publishes immediately. Scheduled Date is enforced by the caller
 * (see /api/tiktok-post mode "due"), not by TikTok.
 */
export async function publishVideo(post: Post): Promise<string> {
  const videoName = post.video.trim();
  if (!videoName) {
    throw new TikTokError(
      "Thiếu Video. Chạy pipeline để tạo video trước.",
    );
  }

  const filePath = resolveVideoPath(videoName);
  if (!filePath) {
    throw new TikTokError(
      `Tên video không hợp lệ: "${videoName}". Chỉ dùng file .mp4, .mov hoặc .webm nằm trong output/.`,
    );
  }

  let size: number;
  try {
    size = (await fs.stat(filePath)).size;
  } catch {
    throw new TikTokError(`Không tìm thấy video "${videoName}" trong output/.`);
  }
  if (size === 0) {
    throw new TikTokError(`Video "${videoName}" rỗng (0 byte).`);
  }
  if (size > MAX_VIDEO_BYTES) {
    throw new TikTokError(`Video "${videoName}" vượt quá giới hạn 4GB của TikTok.`);
  }

  const accessToken = await getAccessToken();
  const { chunkSize, count } = planChunks(size);
  const sourceInfo = {
    source: "FILE_UPLOAD",
    video_size: size,
    chunk_size: chunkSize,
    total_chunk_count: count,
  };

  let init: { publish_id?: string; upload_url?: string };

  if (POST_MODE === "inbox") {
    init = await callApi("/v2/post/publish/inbox/video/init/", accessToken, {
      source_info: sourceInfo,
    });
  } else {
    // TikTok's UX guidelines require querying creator info before a direct post;
    // it also surfaces an unusable token before we spend time uploading.
    await callApi("/v2/post/publish/creator_info/query/", accessToken, {});

    init = await callApi("/v2/post/publish/video/init/", accessToken, {
      post_info: {
        title: composeCaption(post),
        privacy_level: PRIVACY_LEVEL,
      },
      source_info: sourceInfo,
    });
  }

  if (!init.publish_id || !init.upload_url) {
    throw new TikTokError("TikTok không trả về publish_id / upload_url.");
  }

  await uploadChunks(init.upload_url, filePath, videoName, size);
  await confirmPublish(accessToken, init.publish_id);

  return init.publish_id;
}
