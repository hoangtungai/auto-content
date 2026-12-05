import App from "@/components/App";

export const dynamic = "force-dynamic";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const flash =
    params.youtube_connected ? { ok: true, text: "Đã kết nối kênh YouTube." }
    : params.tiktok_connected ? { ok: true, text: "Đã kết nối tài khoản TikTok." }
    : params.youtube_error ? { ok: false, text: params.youtube_error }
    : params.tiktok_error ? { ok: false, text: params.tiktok_error }
    : null;
  return <App initialTab={params.tab === "publish" ? "publish" : "pipeline"} flash={flash} />;
}
