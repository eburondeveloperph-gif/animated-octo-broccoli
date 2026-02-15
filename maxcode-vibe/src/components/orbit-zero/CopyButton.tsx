"use client";

import { Copy, Check } from "lucide-react";
import { useEffect, useState } from "react";

export function CopyButton({ text, className }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(t);
  }, [copied]);

  async function onCopy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      // no-op
    }
  }

  return (
    <button
      type="button"
      onClick={onCopy}
      className={[
        "inline-flex items-center gap-1.5 rounded-md border border-black/10 bg-white/70 px-2 py-1 text-xs font-medium text-zinc-900 backdrop-blur transition hover:bg-white dark:border-white/15 dark:bg-black/40 dark:text-zinc-100 dark:hover:bg-black/55",
        className ?? "",
      ].join(" ")}
      aria-label={copied ? "Copied" : "Copy"}
      title={copied ? "Copied" : "Copy"}
    >
      {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

