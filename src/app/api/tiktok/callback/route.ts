import { NextResponse } from "next/server";

import { exchangeCode } from "@/lib/tiktok-auth";

export const dynamic = "force-dynamic";

/** Send the user back to the table with a message the UI can show. */
function backHome(request: Request, params: Record<string, string>) {
  const url = new URL("/?tab=publish", request.url);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

  const response = NextResponse.redirect(url);
  response.cookies.delete("tiktok_oauth_state");
  response.cookies.delete("tiktok_oauth_verifier");
  return response;
}

/**
 * GET /api/tiktok/callback — finish the authorisation flow.
 *
 * Verifies the returned state against the cookie set by /api/tiktok/auth (CSRF
 * guard), then swaps the code for tokens and stores them in
 * data/tiktok-token.json.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const denied = url.searchParams.get("error");
  if (denied) {
    const detail = url.searchParams.get("error_description") || denied;
    return backHome(request, { tiktok_error: `TikTok từ chối cấp quyền: ${detail}` });
  }

  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code) {
    return backHome(request, { tiktok_error: "TikTok không trả về mã uỷ quyền (code)." });
  }

  // Read the cookies off the request — they were set on the /auth redirect.
  const cookies = request.headers.get("cookie") ?? "";
  const readCookie = (name: string): string | null => {
    const match = cookies.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
    return match ? decodeURIComponent(match[1]) : null;
  };

  const expectedState = readCookie("tiktok_oauth_state");
  if (!expectedState || state !== expectedState) {
    return backHome(request, {
      tiktok_error:
        "State không khớp — có thể phiên uỷ quyền đã hết hạn. Hãy bấm kết nối TikTok lại.",
    });
  }

  try {
    await exchangeCode(code, readCookie("tiktok_oauth_verifier") ?? undefined);
    return backHome(request, { tiktok_connected: "1" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Lỗi không xác định";
    return backHome(request, { tiktok_error: message });
  }
}
