import { NextResponse } from "next/server";

import * as facebook from "@/lib/facebook";
import * as instagram from "@/lib/instagram";
import { connections } from "@/lib/publisher";
import { disconnect as disconnectTikTok } from "@/lib/tiktok-auth";
import { disconnect as disconnectYouTube } from "@/lib/youtube-auth";

export const dynamic = "force-dynamic";

/** GET /api/connections — which platforms are configured / connected. */
export async function GET() {
  return NextResponse.json(await connections());
}

/**
 * POST /api/connections — { platform, action: "check" | "disconnect" }
 * check: Facebook / Instagram use the Page token from .env, so "connecting"
 * means verifying that token against the Graph API.
 */
export async function POST(request: Request) {
  const { platform, action } = (await request.json().catch(() => ({}))) as { platform?: string; action?: string };
  try {
    if (action === "disconnect") {
      if (platform === "youtube") await disconnectYouTube();
      else if (platform === "tiktok") await disconnectTikTok();
      return NextResponse.json({ ok: true, ...(await connections()) });
    }
    if (platform === "facebook") return NextResponse.json({ ok: true, account: await facebook.checkConnection() });
    if (platform === "instagram") return NextResponse.json({ ok: true, account: await instagram.checkConnection() });
    return NextResponse.json({ error: "Nền tảng không hỗ trợ kiểm tra." }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Lỗi không xác định";
    return NextResponse.json({ ok: false, error: message }, { status: 400 });
  }
}
