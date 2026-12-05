"use client";

import { useEffect, useState } from "react";

import PipelineTab from "./PipelineTab";
import PublishTab from "./PublishTab";

type Tab = "pipeline" | "publish";

export default function App({ initialTab, flash }: { initialTab: Tab; flash: { ok: boolean; text: string } | null }) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [notice, setNotice] = useState(flash);

  useEffect(() => {
    // Keep the tab in the URL (OAuth callbacks come back to ?tab=publish), drop one-shot flash params.
    const url = new URL(window.location.href);
    for (const k of ["youtube_connected", "tiktok_connected", "youtube_error", "tiktok_error"]) url.searchParams.delete(k);
    url.searchParams.set("tab", tab);
    window.history.replaceState(null, "", url);
  }, [tab]);

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-20 border-b border-black/5 bg-[#f4f3ef]/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="grid h-9 w-9 place-items-center rounded-xl bg-ink font-display text-sm text-[#38D43A]">AC</div>
            <div>
              <div className="font-display text-lg leading-none">Auto Content</div>
              <div className="text-xs text-black/45">Edit video tự động · đăng đa nền tảng</div>
            </div>
          </div>
          <nav className="ml-auto flex rounded-xl bg-black/[.05] p-1">
            {(
              [
                ["pipeline", "① Pipeline edit"],
                ["publish", "② Video & đăng bài"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                onClick={() => setTab(key)}
                className={`rounded-lg px-4 py-1.5 text-sm font-semibold transition ${
                  tab === key ? "bg-white text-ink shadow-sm" : "text-black/50 hover:text-ink"
                }`}
              >
                {label}
              </button>
            ))}
          </nav>
        </div>
      </header>

      {notice && (
        <div className="mx-auto max-w-7xl px-4 pt-4 sm:px-6">
          <div
            className={`flex items-start justify-between gap-4 rounded-xl px-4 py-3 text-sm ${
              notice.ok ? "bg-brand-soft text-green-900" : "bg-red-50 text-red-800"
            }`}
          >
            <span>{notice.text}</span>
            <button onClick={() => setNotice(null)} className="text-black/40 hover:text-black">
              ✕
            </button>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
        {tab === "pipeline" ? <PipelineTab onOpenPublish={() => setTab("publish")} /> : <PublishTab />}
      </main>
    </div>
  );
}
