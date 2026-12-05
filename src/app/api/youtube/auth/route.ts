import { NextResponse } from "next/server";

import { authorizeUrl, randomState } from "@/lib/youtube-auth";

export const dynamic = "force-dynamic";

/**
 * GET /api/youtube/auth — start the Google authorisation flow.
 *
 * The state travels in a short-lived httpOnly cookie so
 * /api/youtube/callback can verify the response came from the request this
 * browser actually started. No PKCE: Google's Web application client type uses
 * a client secret, which this server-side flow already holds.
 */
export async function GET() {
  try {
    const state = randomState();

    const response = NextResponse.redirect(authorizeUrl(state));
    response.cookies.set("youtube_oauth_state", state, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 600,
    });

    return response;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Lỗi không xác định";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
