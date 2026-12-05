"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { Platform, Post, Status } from "@/lib/types";

type VideoInfo = { label: string; duration: number; kind: string };
type Conn = { configured: boolean; connected: boolean; mode?: string };
type Connections = Record<Platform, Conn>;

const PLATFORM: Record<Platform, { name: string; color: string; icon: string; note: string; limit?: number }> = {
  youtube: {
    name: "YouTube",
    color: "#FF0033",
    icon: "▶",
    note: "Upload ngay, YouTube tự công khai đúng giờ hẹn. Không cần bật máy lúc đó.",
  },
  tiktok: {
    name: "TikTok",
    color: "#111111",
    icon: "♪",
    note: "TikTok không cho hẹn giờ qua API: app tự đăng khi tới giờ (server phải đang chạy).",
    limit: 2200,
  },
  facebook: {
    name: "Facebook",
    color: "#0866FF",
    icon: "f",
    note: "Short → Reels, video dài → video Page. Facebook giữ lịch và tự đăng (cách hiện tại ≥ 10 phút).",
  },
  instagram: {
    name: "Instagram",
    color: "#E1306C",
    icon: "◎",
    note: "Instagram không cho hẹn giờ qua API: app tự đăng Reels khi tới giờ (server phải đang chạy).",
    limit: 2200,
  },
};
const ORDER: Platform[] = ["youtube", "tiktok", "facebook", "instagram"];

const STATUS_BADGE: Record<Status, [string, string]> = {
  draft: ["Nháp", "bg-black/5 text-black/60"],
  todo: ["Chờ đăng", "bg-amber-100 text-amber-800"],
  inprogress: ["Đang upload", "bg-blue-100 text-blue-800"],
  done: ["Đã giao", "bg-brand-soft text-green-800"],
  error: ["Lỗi", "bg-red-100 text-red-700"],
};

/** YouTube's own way of counting the 500-character tag limit. */
function tagChars(tags: string): number {
  const list = tags.split(",").map((t) => t.trim()).filter(Boolean);
  return list.reduce((n, t) => n + t.length + (t.includes(" ") ? 2 : 0), 0) + Math.max(0, list.length - 1);
}
const hashtagCount = (s: string) => (s.match(/#[\p{L}\p{N}_]+/gu) ?? []).length;
const fmtDur = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const runLabel = (id: string) => {
  const m = id.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/);
  return m ? `${m[3]}/${m[2]}/${m[1]} ${m[4]}:${m[5]}` : id;
};

function localNowPlus(minutes: number): string {
  const d = new Date(Date.now() + minutes * 60000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ------------------------------------------------------------------ connections bar
function ConnectionBar({ conns, reload }: { conns: Connections | null; reload: () => void }) {
  const [checks, setChecks] = useState<Partial<Record<Platform, { ok: boolean; text: string }>>>({});
  const [busy, setBusy] = useState<Platform | null>(null);

  async function check(platform: Platform) {
    setBusy(platform);
    const res = await fetch("/api/connections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ platform, action: "check" }),
    });
    const json = await res.json();
    setChecks((c) => ({ ...c, [platform]: { ok: !!json.ok, text: json.ok ? json.account : json.error } }));
    setBusy(null);
  }

  async function disconnect(platform: Platform) {
    if (!confirm(`Ngắt kết nối ${PLATFORM[platform].name}? Token đã lưu sẽ bị xoá.`)) return;
    await fetch("/api/connections", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ platform, action: "disconnect" }),
    });
    reload();
  }

  return (
    <section className="card grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4">
      {ORDER.map((p) => {
        const c = conns?.[p];
        const oauth = p === "youtube" || p === "tiktok";
        const chk = checks[p];
        const ok = oauth ? c?.connected : chk ? chk.ok : c?.configured;
        return (
          <div key={p} className="flex items-center gap-3 rounded-xl bg-black/[.03] p-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-sm font-bold text-white" style={{ background: PLATFORM[p].color }}>
              {PLATFORM[p].icon}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-sm font-semibold">
                {PLATFORM[p].name}
                <span className={`h-2 w-2 rounded-full ${ok ? "bg-brand" : c?.configured ? "bg-amber-400" : "bg-red-400"}`} />
              </div>
              <div className="truncate text-xs text-black/50" title={chk?.text}>
                {!c
                  ? "…"
                  : !c.configured
                    ? "Thiếu key trong .env"
                    : chk
                      ? chk.text
                      : oauth
                        ? c.connected
                          ? `Đã kết nối${p === "tiktok" && c.mode ? ` · ${c.mode}` : ""}`
                          : "Chưa kết nối"
                        : "Dùng Page token trong .env"}
              </div>
            </div>
            {c?.configured &&
              (oauth ? (
                c.connected ? (
                  <button onClick={() => disconnect(p)} className="text-xs text-black/40 hover:text-red-600" title="Ngắt kết nối">
                    ✕
                  </button>
                ) : (
                  <a href={`/api/${p}/auth`} className="btn-primary px-3 py-1.5 text-xs">
                    Kết nối
                  </a>
                )
              ) : (
                <button onClick={() => check(p)} disabled={busy === p} className="btn-ghost px-3 py-1.5 text-xs">
                  {busy === p ? "…" : "Kiểm tra"}
                </button>
              ))}
          </div>
        );
      })}
    </section>
  );
}

// ------------------------------------------------------------------ one platform row
function PlatformPanel({
  post,
  onChange,
  onPublish,
  onCancel,
}: {
  post: Post;
  onChange: (id: number, fields: Partial<Post>) => void;
  onPublish: (ids: number[]) => void;
  onCancel: (ids: number[]) => void;
}) {
  const meta = PLATFORM[post.platform];
  const locked = post.status === "inprogress" || post.status === "done";
  const [badge, badgeCls] = STATUS_BADGE[post.status];
  const isYT = post.platform === "youtube";
  const chars = [...post.description].length;
  const tags = tagChars(post.tags);
  const hashtags = hashtagCount(post.description);

  return (
    <div className="rounded-xl border border-black/[.07] bg-white p-4">
      <div className="mb-3 flex items-center gap-2">
        <span className="grid h-6 w-6 place-items-center rounded-md text-xs font-bold text-white" style={{ background: meta.color }}>
          {meta.icon}
        </span>
        <span className="text-sm font-bold">{meta.name}</span>
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${badgeCls}`}>{badge}</span>
        <span className="ml-auto text-[11px] text-black/40" title={meta.note}>
          ⓘ
        </span>
      </div>

      {isYT && (
        <div className="mb-3">
          <label className="label flex justify-between">
            <span>Title</span>
            <span className={post.title.length > 100 ? "text-red-600" : ""}>{post.title.length}/100</span>
          </label>
          <input value={post.title} disabled={locked} onChange={(e) => onChange(post.id, { title: e.target.value })} className="field font-semibold" />
        </div>
      )}

      <label className="label flex justify-between">
        <span>{isYT ? "Description" : "Caption"}</span>
        <span className={meta.limit && chars > meta.limit ? "text-red-600" : ""}>
          {chars}
          {meta.limit ? `/${meta.limit}` : isYT ? "/5000" : ""}
          {!isYT && ` · ${hashtags} hashtag`}
          {post.platform === "instagram" && hashtags > 5 && " (tối đa 5)"}
        </span>
      </label>
      <textarea
        value={post.description}
        disabled={locked}
        onChange={(e) => onChange(post.id, { description: e.target.value })}
        rows={isYT ? 9 : 4}
        className="field resize-y leading-relaxed"
      />

      {isYT && (
        <div className="mt-3">
          <label className="label flex justify-between">
            <span>Tags (phẩy ngăn cách, chữ thường)</span>
            <span className={tags > 500 ? "text-red-600" : ""}>{tags}/500</span>
          </label>
          <textarea value={post.tags} disabled={locked} onChange={(e) => onChange(post.id, { tags: e.target.value })} rows={3} className="field resize-y text-xs" />
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-end gap-2">
        <div className="min-w-[210px] flex-1">
          <label className="label">Lịch đăng (trống = đăng ngay)</label>
          <input
            type="datetime-local"
            value={post.scheduledDate}
            disabled={locked || post.status === "todo"}
            onChange={(e) => onChange(post.id, { scheduledDate: e.target.value })}
            className="field"
          />
        </div>
        {(post.status === "draft" || post.status === "error") && (
          <button onClick={() => onPublish([post.id])} className="btn-primary">
            {post.scheduledDate ? "Lên lịch" : "Đăng ngay"}
          </button>
        )}
        {post.status === "todo" && (
          <button onClick={() => onCancel([post.id])} className="btn-ghost">
            Huỷ lịch
          </button>
        )}
      </div>

      {post.note && (
        <p className={`mt-2 text-xs ${post.status === "error" ? "text-red-600" : "text-black/50"}`}>
          {post.note}
          {post.postId && <span className="text-black/35"> · ID {post.postId}</span>}
        </p>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ tab
export default function PublishTab() {
  const [posts, setPosts] = useState<Post[]>([]);
  const [videos, setVideos] = useState<Record<string, VideoInfo>>({});
  const [conns, setConns] = useState<Connections | null>(null);
  const [run, setRun] = useState<string>("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [regen, setRegen] = useState(false);
  const [bulkDate, setBulkDate] = useState<Record<string, string>>({});
  const pending = useRef(new Map<number, Partial<Post>>());
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    const [p, c] = await Promise.all([
      fetch("/api/posts", { cache: "no-store" }).then((r) => r.json()),
      fetch("/api/connections", { cache: "no-store" }).then((r) => r.json()),
    ]);
    if (p.error) setError(p.error);
    else {
      // Keep unsaved local edits on top of the fresh server copy.
      setPosts((p.posts as Post[]).map((row) => ({ ...row, ...(pending.current.get(row.id) ?? {}) })));
      setVideos(p.videos);
    }
    setConns(c);
    setLoaded(true);
  }, []);

  const busy = posts.some((p) => p.status === "todo" || p.status === "inprogress");
  useEffect(() => {
    void load();
    const t = setInterval(load, busy ? 4000 : 15000);
    return () => clearInterval(t);
  }, [load, busy]);

  const runs = useMemo(() => [...new Set(posts.map((p) => p.run))].sort().reverse(), [posts]);
  const activeRun = run || runs[0] || "";

  const flush = useCallback(async () => {
    if (!pending.current.size) return;
    const updates = [...pending.current.entries()].map(([id, f]) => ({ id, ...f }));
    pending.current.clear();
    const res = await fetch("/api/posts", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ updates }) });
    if (!res.ok) setError((await res.json()).error);
  }, []);

  function onChange(id: number, fields: Partial<Post>) {
    setPosts((all) => all.map((p) => (p.id === id ? { ...p, ...fields } : p)));
    pending.current.set(id, { ...(pending.current.get(id) ?? {}), ...fields });
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flush, 700);
  }

  async function publish(ids: number[], scheduledDate?: string) {
    await flush();
    setError(null);
    const res = await fetch("/api/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids, ...(scheduledDate !== undefined ? { scheduledDate } : {}) }),
    });
    const json = await res.json();
    if (!res.ok) return setError(json.error);
    setPosts(json.posts);
  }

  async function cancel(ids: number[]) {
    const res = await fetch("/api/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids, action: "cancel" }),
    });
    const json = await res.json();
    if (res.ok) setPosts(json.posts);
  }

  async function regenerate() {
    if (!confirm("Nhờ Claude viết lại title, description, tags, caption cho các bài còn ở trạng thái Nháp?")) return;
    setRegen(true);
    setError(null);
    const res = await fetch("/api/metadata", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ run: activeRun }) });
    if (!res.ok) setError((await res.json()).error);
    setRegen(false);
    await load();
  }

  const items = useMemo(() => {
    const map = new Map<string, Post[]>();
    for (const p of posts.filter((x) => x.run === activeRun)) {
      map.set(p.item, [...(map.get(p.item) ?? []), p]);
    }
    return [...map.entries()].sort(([a], [b]) => (a === "long" ? -1 : b === "long" ? 1 : a.localeCompare(b)));
  }, [posts, activeRun]);

  return (
    <div className="space-y-6">
      <ConnectionBar conns={conns} reload={load} />

      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-display text-lg">Video đã edit</h2>
        {runs.length > 0 && (
          <select value={activeRun} onChange={(e) => setRun(e.target.value)} className="field w-auto py-1.5">
            {runs.map((r) => (
              <option key={r} value={r}>
                Lượt {runLabel(r)}
              </option>
            ))}
          </select>
        )}
        {activeRun && (
          <button onClick={regenerate} disabled={regen} className="btn-ghost ml-auto py-1.5">
            {regen ? "Claude đang viết…" : "✦ Tạo lại metadata bằng Claude"}
          </button>
        )}
      </div>

      {error && <div className="whitespace-pre-wrap rounded-xl bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      {loaded && !items.length && (
        <div className="card grid h-72 place-items-center text-center text-sm text-black/45">
          <div>
            <div className="mb-2 text-4xl">📭</div>
            Chưa có video nào. Chạy pipeline ở tab ① — khi xong, video và thông tin đăng bài sẽ hiện ở đây.
          </div>
        </div>
      )}

      {items.map(([item, rows]) => {
        const info = videos[`${activeRun}|${item}`];
        const isShort = rows[0].kind === "short";
        const draftIds = rows.filter((r) => r.status === "draft" || r.status === "error").map((r) => r.id);
        const ordered = ORDER.map((p) => rows.find((r) => r.platform === p)).filter((r): r is Post => !!r);
        return (
          <section key={item} className="card overflow-hidden">
            <div className={`grid gap-0 ${isShort ? "lg:grid-cols-[300px_1fr]" : "lg:grid-cols-[440px_1fr]"}`}>
              <div className="border-b border-black/5 bg-[#101216] p-4 lg:border-b-0 lg:border-r">
                <video
                  src={`/api/media/${rows[0].video}`}
                  controls
                  preload="metadata"
                  className={`mx-auto w-full rounded-lg bg-black ${isShort ? "aspect-[9/16] max-w-[270px]" : "aspect-video"}`}
                />
                <div className="mt-3 text-white">
                  <div className="font-display text-base">{info?.label ?? item}</div>
                  <div className="text-xs text-white/50">
                    {isShort ? "Short 9:16" : "Video dài 16:9"}
                    {info?.duration ? ` · ${fmtDur(info.duration)}` : ""} · {rows[0].video}
                  </div>
                </div>
                <div className="mt-4 rounded-xl bg-white/[.06] p-3">
                  <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-white/50">
                    Đăng cả 4 nền tảng cùng lúc
                  </label>
                  <input
                    type="datetime-local"
                    value={bulkDate[item] ?? ""}
                    min={localNowPlus(0)}
                    onChange={(e) => setBulkDate((b) => ({ ...b, [item]: e.target.value }))}
                    className="w-full rounded-lg border border-white/10 bg-white/10 px-3 py-2 text-sm text-white [color-scheme:dark]"
                  />
                  <div className="mt-2 flex gap-2">
                    <button
                      onClick={() => setBulkDate((b) => ({ ...b, [item]: localNowPlus(30) }))}
                      className="rounded-lg bg-white/10 px-2.5 py-1 text-xs text-white/80 hover:bg-white/20"
                    >
                      +30 phút
                    </button>
                    <button
                      onClick={() => setBulkDate((b) => ({ ...b, [item]: localNowPlus(24 * 60) }))}
                      className="rounded-lg bg-white/10 px-2.5 py-1 text-xs text-white/80 hover:bg-white/20"
                    >
                      Ngày mai
                    </button>
                  </div>
                  <button
                    disabled={!draftIds.length}
                    onClick={() => publish(draftIds, bulkDate[item] ?? "")}
                    className="btn-brand mt-3 w-full"
                  >
                    {bulkDate[item] ? `Lên lịch ${draftIds.length} nền tảng` : `Đăng ngay ${draftIds.length} nền tảng`}
                  </button>
                </div>
              </div>

              <div className="grid gap-3 bg-[#fafaf8] p-4 xl:grid-cols-2">
                {ordered.map((post) => (
                  <PlatformPanel key={post.id} post={post} onChange={onChange} onPublish={(ids) => publish(ids)} onCancel={cancel} />
                ))}
              </div>
            </div>
          </section>
        );
      })}

      {items.length > 0 && (
        <p className="text-xs leading-relaxed text-black/45">
          Mọi thay đổi tự lưu vào <code className="rounded bg-black/5 px-1">data/content.xlsx</code>. YouTube và Facebook giữ lịch phía nền tảng;
          TikTok và Instagram không có API hẹn giờ nên app tự đăng khi tới giờ — hãy để server chạy tới lúc đó.
          {posts.some((p) => p.platform === "tiktok") && conns?.tiktok.mode === "inbox" &&
            " TikTok đang ở chế độ inbox: video vào Hộp thư/nháp, bạn dán caption và bấm đăng trong app."}
        </p>
      )}
    </div>
  );
}
