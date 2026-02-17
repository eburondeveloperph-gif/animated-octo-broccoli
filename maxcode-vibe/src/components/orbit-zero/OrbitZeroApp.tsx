"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Settings2, Square, Send, Plus, Circle } from "lucide-react";
import { ArtifactsPanel } from "./ArtifactsPanel";
import { MarkdownMessage } from "./MarkdownMessage";
import { extractArtifacts, OrbitZeroMessage } from "@/lib/artifacts";
import { ORBIT_ZERO_DEFAULT_MODEL } from "@/lib/orbit-zero";

type ChatRole = "user" | "assistant";
type ChatMessage = { id: string; role: ChatRole; content: string; createdAt: number };

type OllamaStatus =
  | { ok: true; host: string; models?: string[] }
  | { ok: false; host: string; error: string };

const STORAGE_KEY = "orbit-zero:v1";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function extractOllamaDelta(json: unknown): string {
  if (!isRecord(json)) return "";

  const msg = json.message;
  if (isRecord(msg) && typeof msg.content === "string") return msg.content;
  if (typeof json.response === "string") return json.response;

  return "";
}

function safeJsonParse<T>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

function OrbitMark() {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 22 22"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="text-zinc-900 dark:text-zinc-100"
    >
      <circle cx="11" cy="11" r="2.7" fill="currentColor" opacity="0.9" />
      <path
        d="M3.2 12.3C5.1 16.5 10.9 18.3 15.6 16.6C20.2 14.9 21.9 9.7 19.6 6.3"
        stroke="currentColor"
        strokeOpacity="0.55"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <path
        d="M18.8 9.7C16.9 5.5 11.1 3.7 6.4 5.4C1.8 7.1 0.1 12.3 2.4 15.7"
        stroke="currentColor"
        strokeOpacity="0.25"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function OrbitZeroApp() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [model, setModel] = useState(ORBIT_ZERO_DEFAULT_MODEL);
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | undefined>(undefined);
  const [streaming, setStreaming] = useState(false);
  const [status, setStatus] = useState<OllamaStatus | null>(null);
  const [modelDraft, setModelDraft] = useState(model);

  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const installedModels = status && status.ok ? status.models : undefined;
  const modelInstalled = installedModels ? installedModels.includes(model) : true;

  const artifacts = useMemo(() => {
    const m: OrbitZeroMessage[] = messages.map((x) => ({ id: x.id, role: x.role, content: x.content }));
    return extractArtifacts(m);
  }, [messages]);

  useEffect(() => {
    // Load local state after hydration.
    const saved = safeJsonParse<{
      model?: string;
      messages?: ChatMessage[];
    }>(typeof window === "undefined" ? null : localStorage.getItem(STORAGE_KEY));

    if (saved?.model && typeof saved.model === "string") {
      setModel(saved.model);
      setModelDraft(saved.model);
    }
    if (Array.isArray(saved?.messages)) {
      setMessages(saved.messages.filter((m) => m && (m.role === "user" || m.role === "assistant")));
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ model, messages }));
  }, [model, messages]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages]);

  useEffect(() => {
    if (!textareaRef.current) return;
    textareaRef.current.style.height = "0px";
    textareaRef.current.style.height = `${Math.min(textareaRef.current.scrollHeight, 180)}px`;
  }, [input]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/status", { cache: "no-store" });
        const json = (await res.json()) as OllamaStatus;
        if (!alive) return;
        setStatus(json);
      } catch (e) {
        if (!alive) return;
        setStatus({ ok: false, host: "http://127.0.0.1:11434", error: (e as Error)?.message ?? "Unknown error" });
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  function newChat() {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setMessages([]);
    setSelectedArtifactId(undefined);
    setInput("");
  }

  async function stop() {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
  }

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed) return;

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: trimmed,
      createdAt: Date.now(),
    };
    const assistantId = crypto.randomUUID();
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: "assistant",
      content: "",
      createdAt: Date.now(),
    };

    const conversation = [...messages, userMsg];
    setMessages([...conversation, assistantMsg]);
    setInput("");
    setStreaming(true);

    const ac = new AbortController();
    abortRef.current = ac;

    let assistantText = "";

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: conversation.map((m) => ({ role: m.role, content: m.content })),
        }),
        signal: ac.signal,
      });

      if (!res.ok || !res.body) {
        const text = await res.text();
        assistantText = text || `Request failed (${res.status})`;
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, content: assistantText } : m)),
        );
        setStreaming(false);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          const trimmedLine = line.trim();
          if (!trimmedLine) continue;

          try {
            const json: unknown = JSON.parse(trimmedLine);
            const delta = extractOllamaDelta(json);
            if (typeof delta === "string" && delta.length) {
              assistantText += delta;
              setMessages((prev) =>
                prev.map((m) => (m.id === assistantId ? { ...m, content: assistantText } : m)),
              );
            }
          } catch {
            // Ignore malformed NDJSON lines.
          }
        }
      }
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return;
      assistantText =
        (e as Error)?.message ??
        "Failed to reach Ollama. Make sure Ollama is running and the model is pulled.";
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantId ? { ...m, content: assistantText } : m)),
      );
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (streaming) return;
    void sendMessage(input);
  }

  const suggestions = [
    "Generate a Next.js API route that validates input with zod.",
    "Refactor this function for readability and add tests.",
    "Explain this error message and propose a fix.",
    "Design a database schema for a TODO app (Postgres).",
  ];

  return (
    <div className="relative min-h-screen bg-[linear-gradient(180deg,#fbfbf8_0%,#f2f3f6_60%,#eef1f7_100%)] text-zinc-900 dark:bg-[linear-gradient(180deg,#06080b_0%,#070b12_60%,#06080b_100%)] dark:text-zinc-100">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(circle_at_12%_0%,rgba(56,189,248,0.26),transparent_55%),radial-gradient(circle_at_85%_10%,rgba(34,197,94,0.20),transparent_52%)] dark:bg-[radial-gradient(circle_at_12%_0%,rgba(56,189,248,0.22),transparent_60%),radial-gradient(circle_at_85%_10%,rgba(34,197,94,0.16),transparent_55%)]" />
      <div className="pointer-events-none fixed inset-0 opacity-30 bg-[linear-gradient(to_right,rgba(0,0,0,0.05)_1px,transparent_1px),linear-gradient(to_bottom,rgba(0,0,0,0.05)_1px,transparent_1px)] bg-size-[72px_72px] dark:opacity-25 dark:bg-[linear-gradient(to_right,rgba(255,255,255,0.06)_1px,transparent_1px),linear-gradient(to_bottom,rgba(255,255,255,0.06)_1px,transparent_1px)]" />

      <div className="relative mx-auto flex min-h-screen max-w-[1200px] flex-col px-4 py-5 sm:px-6">
        <header className="flex items-center justify-between gap-3 rounded-2xl border border-black/10 bg-white/55 px-4 py-3 shadow-sm backdrop-blur dark:border-white/15 dark:bg-black/30">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-2xl border border-black/10 bg-white/70 shadow-sm dark:border-white/15 dark:bg-black/35">
              <OrbitMark />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <div className="text-sm font-semibold tracking-tight">Orbit Zero</div>
                <span className="rounded-full border border-black/10 bg-black/3 px-2 py-0.5 text-[11px] text-zinc-700 dark:border-white/15 dark:bg-white/10 dark:text-zinc-200">
                  local
                </span>
              </div>
              <div className="text-xs text-zinc-600 dark:text-zinc-300">
                Coding chatbot via Ollama
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="hidden items-center gap-2 rounded-xl border border-black/10 bg-white/55 px-3 py-2 text-xs text-zinc-700 shadow-sm backdrop-blur dark:border-white/15 dark:bg-black/25 dark:text-zinc-200 sm:flex">
              <Circle
                className={[
                  "h-3.5 w-3.5",
                  status?.ok ? "text-emerald-500" : "text-rose-500",
                ].join(" ")}
                fill="currentColor"
              />
              <span className="font-medium">{status?.ok ? "Ollama connected" : "Ollama offline"}</span>
            </div>

            <details className="relative">
              <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl border border-black/10 bg-white/55 px-3 py-2 text-xs text-zinc-700 shadow-sm backdrop-blur transition hover:bg-white/70 dark:border-white/15 dark:bg-black/25 dark:text-zinc-200 dark:hover:bg-black/35">
                <Settings2 className="h-4 w-4" />
                <span className="hidden sm:inline">Model:</span>
                <span className="font-mono text-[11px]">{model}</span>
              </summary>
              <div className="absolute right-0 z-20 mt-2 w-[320px] overflow-hidden rounded-2xl border border-black/10 bg-white/80 p-3 shadow-lg backdrop-blur dark:border-white/15 dark:bg-black/55">
                <div className="text-sm font-semibold tracking-tight">Settings</div>
                <div className="mt-1 text-xs text-zinc-600 dark:text-zinc-300">
                  Defaults to <span className="font-mono">{ORBIT_ZERO_DEFAULT_MODEL}</span>.
                </div>

                <label className="mt-3 block text-xs font-medium text-zinc-700 dark:text-zinc-200">
                  Ollama model
                </label>
                <input
                  value={modelDraft}
                  onChange={(e) => setModelDraft(e.target.value)}
                  placeholder={ORBIT_ZERO_DEFAULT_MODEL}
                  className="mt-1 w-full rounded-xl border border-black/10 bg-white/80 px-3 py-2 text-sm text-zinc-900 shadow-sm outline-none ring-0 placeholder:text-zinc-400 focus:border-black/20 dark:border-white/15 dark:bg-black/35 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-white/25"
                />

                {installedModels?.length ? (
                  <div className="mt-3">
                    <div className="text-[11px] font-medium text-zinc-700 dark:text-zinc-200">
                      Installed models
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {installedModels.slice(0, 10).map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setModelDraft(m)}
                          className="rounded-lg border border-black/10 bg-black/3 px-2 py-1 text-[11px] font-medium text-zinc-800 transition hover:bg-black/5 dark:border-white/15 dark:bg-white/10 dark:text-zinc-100 dark:hover:bg-white/15"
                          title={m}
                        >
                          <span className="font-mono">{m}</span>
                        </button>
                      ))}
                      {installedModels.length > 10 ? (
                        <span className="px-2 py-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                          +{installedModels.length - 10} more
                        </span>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {!modelInstalled ? (
                  <div className="mt-3 rounded-xl border border-amber-500/20 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-400/25 dark:bg-amber-950/25 dark:text-amber-100">
                    This model isn&apos;t installed in Ollama. Pick an installed model above or run{" "}
                    <span className="font-mono">ollama pull {model}</span>.
                  </div>
                ) : null}

                <div className="mt-3 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setModel(ORBIT_ZERO_DEFAULT_MODEL);
                      setModelDraft(ORBIT_ZERO_DEFAULT_MODEL);
                    }}
                    className="rounded-xl border border-black/10 bg-black/3 px-3 py-2 text-xs font-medium text-zinc-800 transition hover:bg-black/5 dark:border-white/15 dark:bg-white/10 dark:text-zinc-100 dark:hover:bg-white/15"
                  >
                    Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => setModel(modelDraft.trim() || ORBIT_ZERO_DEFAULT_MODEL)}
                    className="rounded-xl bg-zinc-900 px-3 py-2 text-xs font-medium text-white shadow-sm transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white"
                  >
                    Save
                  </button>
                </div>
              </div>
            </details>

            <button
              type="button"
              onClick={newChat}
              className="inline-flex items-center gap-2 rounded-xl border border-black/10 bg-white/55 px-3 py-2 text-xs font-medium text-zinc-800 shadow-sm backdrop-blur transition hover:bg-white/70 dark:border-white/15 dark:bg-black/25 dark:text-zinc-100 dark:hover:bg-black/35"
              title="New chat"
            >
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">New</span>
            </button>
          </div>
        </header>

        <main className="mt-5 grid flex-1 gap-4 lg:grid-cols-[1fr_420px]">
          <section className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-black/10 bg-white/55 shadow-sm backdrop-blur dark:border-white/15 dark:bg-black/30">
            <div className="flex items-center justify-between gap-2 border-b border-black/10 px-4 py-3 dark:border-white/15">
              <div className="text-sm font-semibold tracking-tight">Chat</div>
              <div className="text-xs text-zinc-600 dark:text-zinc-300">
                Model <span className="font-mono">{model}</span>
              </div>
            </div>

            {!status?.ok ? (
              <div className="border-b border-black/10 bg-rose-50 px-4 py-3 text-sm text-rose-900 dark:border-white/15 dark:bg-rose-950/30 dark:text-rose-100">
                <div className="font-semibold">Ollama is not reachable.</div>
                <div className="mt-1 text-xs opacity-90">
                  Run{" "}
                  <span className="font-mono">ollama pull {ORBIT_ZERO_DEFAULT_MODEL}</span>{" "}
                  and start Ollama (usually{" "}
                  <span className="font-mono">ollama serve</span>).
                </div>
              </div>
            ) : null}

            <div className="min-h-0 flex-1 overflow-auto px-4 py-4">
              {messages.length === 0 ? (
                <div className="mx-auto max-w-[720px]">
                  <div className="mt-2 text-balance text-2xl font-semibold leading-tight tracking-tight">
                    Build faster. Stay local.
                  </div>
                  <div className="mt-2 max-w-[54ch] text-sm leading-6 text-zinc-600 dark:text-zinc-300">
                    Orbit Zero talks to your local Ollama runtime and keeps your prompts on your machine.
                  </div>

                  <div className="mt-6 grid gap-2 sm:grid-cols-2">
                    {suggestions.map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setInput(s)}
                        className="rounded-2xl border border-black/10 bg-white/65 p-4 text-left text-sm leading-6 text-zinc-800 shadow-sm transition hover:bg-white dark:border-white/15 dark:bg-black/25 dark:text-zinc-100 dark:hover:bg-black/35"
                      >
                        {s}
                      </button>
                    ))}
                  </div>

                  <div className="mt-6 text-xs text-zinc-500 dark:text-zinc-400">
                    Tip: ask for code with file paths, for example:{" "}
                    <span className="font-mono">“Create src/app/api/foo/route.ts”</span>.
                  </div>
                </div>
              ) : (
                <div className="mx-auto grid max-w-[820px] gap-3">
                  {messages.map((m) => (
                    <div
                      key={m.id}
                      className={[
                        "flex w-full",
                        m.role === "user" ? "justify-end" : "justify-start",
                      ].join(" ")}
                    >
                      <div
                        className={[
                          "max-w-[95%] rounded-2xl px-4 py-3 shadow-sm",
                          m.role === "user"
                            ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                            : "border border-black/10 bg-white/70 text-zinc-900 backdrop-blur dark:border-white/15 dark:bg-black/25 dark:text-zinc-100",
                        ].join(" ")}
                      >
                        {m.role === "assistant" ? (
                          <MarkdownMessage content={m.content || (streaming ? "…" : "")} />
                        ) : (
                          <div className="whitespace-pre-wrap text-sm leading-6">{m.content}</div>
                        )}
                      </div>
                    </div>
                  ))}
                  <div ref={endRef} />
                </div>
              )}
            </div>

            <form onSubmit={onSubmit} className="border-t border-black/10 p-3 dark:border-white/15">
              <div className="flex items-end gap-2 rounded-2xl border border-black/10 bg-white/70 p-2 shadow-sm backdrop-blur dark:border-white/15 dark:bg-black/25">
                <div className="relative mb-2 ml-1 flex items-center justify-center">
                  <div className="relative">
                    <select
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      className="max-w-[120px] cursor-pointer appearance-none rounded-lg bg-black/5 py-1.5 pl-2 pr-6 text-xs font-medium text-zinc-700 outline-none transition hover:bg-black/10 dark:bg-white/10 dark:text-zinc-200 dark:hover:bg-white/15"
                      title="Select model"
                    >
                      {installedModels?.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      )) ?? <option value={model}>{model}</option>}
                      {!installedModels?.includes(model) && (
                        <option value={model}>{model}</option>
                      )}
                    </select>
                    <div className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-zinc-500 dark:text-zinc-400">
                      <svg
                        width="10"
                        height="10"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="m6 9 6 6 6-6" />
                      </svg>
                    </div>
                  </div>
                </div>

                <textarea
                  ref={textareaRef}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Ask Orbit Zero to write code, explain errors, or refactor."
                  className="max-h-[180px] min-h-[44px] flex-1 resize-none bg-transparent px-2 py-2 text-sm leading-6 text-zinc-900 outline-none placeholder:text-zinc-400 dark:text-zinc-100 dark:placeholder:text-zinc-500"
                />

                {streaming ? (
                  <button
                    type="button"
                    onClick={stop}
                    className="inline-flex h-10 items-center gap-2 rounded-xl bg-rose-600 px-3 text-xs font-medium text-white shadow-sm transition hover:bg-rose-500"
                    title="Stop"
                  >
                    <Square className="h-4 w-4" />
                    Stop
                  </button>
                ) : (
                  <button
                    type="submit"
                    disabled={!input.trim()}
                    className="inline-flex h-10 items-center gap-2 rounded-xl bg-zinc-900 px-3 text-xs font-medium text-white shadow-sm transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white"
                    title="Send"
                  >
                    <Send className="h-4 w-4" />
                    Send
                  </button>
                )}
              </div>

              <div className="mt-2 flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400">
                <div className="flex items-center gap-2">
                  <span className="hidden sm:inline">Orbit Zero runs locally.</span>
                  <span className="font-mono">{status?.host ?? "http://127.0.0.1:11434"}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void sendMessage(input)}
                  className="hidden items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-medium text-zinc-600 transition hover:bg-black/4 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-white/10 dark:hover:text-white sm:inline-flex"
                  disabled={streaming || !input.trim()}
                  title="Quick send"
                >
                  <Settings2 className="h-3.5 w-3.5" />
                  Quick send
                </button>
              </div>
            </form>
          </section>

          <div className="min-h-0">
            <ArtifactsPanel
              artifacts={artifacts}
              selectedId={selectedArtifactId}
              onSelect={setSelectedArtifactId}
            />
          </div>
        </main>
      </div>
    </div>
  );
}
