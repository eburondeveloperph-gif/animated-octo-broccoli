"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CopyButton } from "./CopyButton";

function parseMeta(meta: unknown): { file?: string } {
  if (typeof meta !== "string") return {};
  const m = meta.match(/\bfile=([^\s]+)/);
  if (!m) return {};
  return { file: m[1] };
}

export function MarkdownMessage({ content }: { content: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={{
        a: ({ children, ...props }) => (
          <a
            {...props}
            className="underline decoration-black/30 underline-offset-4 hover:decoration-black/60 dark:decoration-white/30 dark:hover:decoration-white/60"
            target="_blank"
            rel="noreferrer"
          >
            {children}
          </a>
        ),
        code: ({ className, children, node, ...props }) => {
          const isBlock = String(className ?? "").startsWith("language-");
          const code = String(children ?? "").replace(/\n$/, "");

          if (!isBlock) {
            return (
              <code
                {...props}
                className="rounded bg-black/[0.04] px-1 py-0.5 font-mono text-[0.95em] text-zinc-900 dark:bg-white/10 dark:text-zinc-100"
              >
                {children}
              </code>
            );
          }

          const lang = String(className ?? "").replace("language-", "") || "text";
          const n = node as unknown as { data?: { meta?: unknown }; meta?: unknown };
          const meta = parseMeta(n?.data?.meta ?? n?.meta);

          return (
            <div className="my-3 overflow-hidden rounded-xl border border-black/10 bg-white/60 shadow-sm backdrop-blur dark:border-white/15 dark:bg-black/35">
              <div className="flex items-center justify-between gap-2 border-b border-black/10 px-3 py-2 text-xs text-zinc-700 dark:border-white/15 dark:text-zinc-200">
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-black/[0.04] px-1.5 py-0.5 font-mono text-[11px] text-zinc-800 dark:bg-white/10 dark:text-zinc-100">
                    {lang}
                  </span>
                  {meta.file ? (
                    <span className="font-mono text-[11px] text-zinc-600 dark:text-zinc-300">
                      {meta.file}
                    </span>
                  ) : null}
                </div>
                <CopyButton text={code} />
              </div>
              <pre className="max-h-[520px] overflow-auto p-3 text-[12.5px] leading-5 text-zinc-900 dark:text-zinc-100">
                <code className="font-mono">{code}</code>
              </pre>
            </div>
          );
        },
        p: ({ children }) => <p className="my-2 leading-7">{children}</p>,
        ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5">{children}</ul>,
        ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5">{children}</ol>,
        li: ({ children }) => <li className="leading-7">{children}</li>,
      }}
    >
      {content}
    </ReactMarkdown>
  );
}
