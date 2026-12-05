import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";

import { resolveVideoPath, videoMimeTypeFor } from "@/lib/paths";

export const dynamic = "force-dynamic";

/**
 * GET /api/media/<run>/<file>.mp4 — stream an edited video from output/ for the
 * preview player. Honours Range so the player can seek without buffering the file.
 */
export async function GET(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const { path: segments } = await params;
  const filePath = resolveVideoPath(segments.map(decodeURIComponent).join("/"));
  if (!filePath) return NextResponse.json({ error: "Đường dẫn không hợp lệ." }, { status: 400 });

  try {
    const size = (await fs.stat(filePath)).size;
    const headers = { "Content-Type": videoMimeTypeFor(filePath), "Accept-Ranges": "bytes", "Cache-Control": "no-store" };
    const match = request.headers.get("range")?.match(/^bytes=(\d*)-(\d*)$/);
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      if (Number.isNaN(start) || start >= size || end < start) {
        return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
      }
      const stream = Readable.toWeb(createReadStream(filePath, { start, end })) as ReadableStream;
      return new NextResponse(stream, {
        status: 206,
        headers: { ...headers, "Content-Length": String(end - start + 1), "Content-Range": `bytes ${start}-${end}/${size}` },
      });
    }
    const stream = Readable.toWeb(createReadStream(filePath)) as ReadableStream;
    return new NextResponse(stream, { headers: { ...headers, "Content-Length": String(size) } });
  } catch {
    return NextResponse.json({ error: "Không tìm thấy file." }, { status: 404 });
  }
}
