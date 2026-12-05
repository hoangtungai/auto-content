import { NextResponse } from "next/server";

import {
  authorizeUrl,
  makeCodeVerifier,
  randomState,
  usePkce,
} from "@/lib/tiktok-auth";

export const dynamic = "force-dynamic";

/**
 * GET /api/tiktok/auth — start the TikTok authorisation flow.
 *
 * The state (and the PKCE verifier, when enabled) travel in short-lived
 * httpOnly cookies so /api/tiktok/callback can verify the response came from
 * the request this browser actually started.
 */
export async function GET() {
  try {
    const state = randomState();
    const verifier = usePkce() ? makeCodeVerifier() : undefined;

    const response = NextResponse.redirect(authorizeUrl(state, verifier));
    const cookie = {
      httpOnly: true,
      sameSite: "lax" as const,
      path: "/",
      maxAge: 600,
    };
    response.cookies.set("tiktok_oauth_state", state, cookie);
    if (verifier) response.cookies.set("tiktok_oauth_verifier", verifier, cookie);

    return response;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Lỗi không xác định";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
