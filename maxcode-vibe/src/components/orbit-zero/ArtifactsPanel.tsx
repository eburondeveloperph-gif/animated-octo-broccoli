"use client";

import { OrbitZeroArtifact } from "@/lib/artifacts";
import { CopyButton } from "./CopyButton";

export function ArtifactsPanel({
  artifacts,
  selectedId,
  onSelect,
}: {
  artifacts: OrbitZeroArtifact[];
  selectedId?: string;
  onSelect: (id: string) => void;
}) {
  const selected = artifacts.find((a) => a.id === selectedId) ?? artifacts[0];

  return (
    <aside className="flex h-full flex-col overflow-hidden rounded-2xl border border-black/10 bg-white/55 shadow-sm backdrop-blur dark:border-white/15 dark:bg-black/30">
      <div className="flex items-center justify-between gap-2 border-b border-black/10 px-4 py-3 dark:border-white/15">
        <div>
          <div className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Artifacts
          </div>
          <div className="text-xs text-zinc-600 dark:text-zinc-300">
            Code blocks extracted from the chat
          </div>
        </div>
        <div className="text-xs text-zinc-600 dark:text-zinc-300">{artifacts.length}</div>
      </div>

      {artifacts.length === 0 ? (
        <div className="p-4 text-sm text-zinc-600 dark:text-zinc-300">
          No code blocks yet. Ask Orbit Zero to generate code and it will show up here.
        </div>
      ) : (
        <div className="grid h-full grid-rows-[auto_1fr]">
          <div className="max-h-[220px] overflow-auto border-b border-black/10 p-2 dark:border-white/15">
            <div className="grid gap-1">
              {artifacts.map((a) => {
                const active = a.id === (selected?.id ?? "");
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => onSelect(a.id)}
                    className={[
                      "flex items-center justify-between gap-2 rounded-xl px-3 py-2 text-left transition",
                      active
                        ? "bg-black/[0.06] text-zinc-900 dark:bg-white/10 dark:text-zinc-100"
                        : "hover:bg-black/[0.04] text-zinc-700 dark:text-zinc-200 dark:hover:bg-white/5",
                    ].join(" ")}
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-medium">{a.title}</div>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] text-zinc-600 dark:text-zinc-300">
                        <span className="rounded-md bg-black/[0.04] px-1.5 py-0.5 font-mono dark:bg-white/10">
                          {a.lang}
                        </span>
                        <span className="truncate">{a.code.split("\n").length} lines</span>
                      </div>
                    </div>
                    <div className="text-[11px] text-zinc-500 dark:text-zinc-400">#{a.index}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex min-h-0 flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-black/10 px-3 py-2 text-xs text-zinc-700 dark:border-white/15 dark:text-zinc-200">
              <div className="min-w-0 truncate font-mono text-[11px]">
                {selected?.file ? selected.file : selected?.title}
              </div>
              {selected ? <CopyButton text={selected.code} /> : null}
            </div>
            <pre className="min-h-0 flex-1 overflow-auto p-3 text-[12.5px] leading-5 text-zinc-900 dark:text-zinc-100">
              <code className="font-mono">{selected?.code ?? ""}</code>
            </pre>
          </div>
        </div>
      )}
    </aside>
  );
}

