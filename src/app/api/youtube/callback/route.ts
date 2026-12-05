import { NextResponse } from "next/server";

import { exchangeCode } from "@/lib/youtube-auth";

export const dynamic = "force-dynamic";

/** Send the user back to the table with a message the UI can show. */
function backHome(request: Request, params: Record<string, string>) {
  const url = new URL("/?tab=publish", request.url);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

  const response = NextResponse.redirect(url);
  response.cookies.delete("youtube_oauth_state");
  return response;
}

/**
 * GET /api/youtube/callback — finish the Google authorisation flow.
 *
 * Verifies the returned state against the cookie set by /api/youtube/auth (CSRF
 * guard), then swaps the code for tokens and stores them in
 * data/youtube-token.json.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const denied = url.searchParams.get("error");
  if (denied) {
    const detail = url.searchParams.get("error_description") || denied;
    return backHome(request, { youtube_error: `Google từ chối cấp quyền: ${detail}` });
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code) {
    return backHome(request, { youtube_error: "Google không trả về mã uỷ quyền (code)." });
  }

  // Read the cookie off the request — it was set on the /auth redirect.
  const cookies = request.headers.get("cookie") ?? "";
  const match = cookies.match(/(?:^|;\s*)youtube_oauth_state=([^;]*)/);
  const expectedState = match ? decodeURIComponent(match[1]) : null;
  if (!expectedState || state !== expectedState) {
    return backHome(request, {
      youtube_error:
        "State không khớp — có thể phiên uỷ quyền đã hết hạn. Hãy bấm kết nối YouTube lại.",
    });
  }

  try {
    await exchangeCode(code);
    return backHome(request, { youtube_connected: "1" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Lỗi không xác định";
    return backHome(request, { youtube_error: message });
  }
}
