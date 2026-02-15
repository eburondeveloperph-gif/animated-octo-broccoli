import { NextRequest } from "next/server";
import { ORBIT_ZERO_DEFAULT_MODEL, ORBIT_ZERO_SYSTEM_PROMPT } from "@/lib/orbit-zero";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type IncomingMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseIncomingMessages(raw: unknown): IncomingMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: IncomingMessage[] = [];

  for (const item of raw) {
    if (!isRecord(item)) continue;
    const role = item.role;
    const content = item.content;
    if (
      (role === "system" || role === "user" || role === "assistant") &&
      typeof content === "string"
    ) {
      out.push({ role, content });
    }
  }

  return out;
}

function normalizeHost(raw: string): string {
  const host = raw.trim().replace(/\/+$/, "");
  return host || "http://127.0.0.1:11434";
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const record = isRecord(body) ? body : {};
  const host = normalizeHost(process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434");
  const model =
    (typeof record.model === "string" && record.model.trim()) ||
    process.env.ORBIT_ZERO_MODEL ||
    ORBIT_ZERO_DEFAULT_MODEL;
  const incomingMessages = parseIncomingMessages(record.messages);

  if (!incomingMessages.length) {
    return Response.json({ error: "Missing messages" }, { status: 400 });
  }

  const hasSystem = incomingMessages.some((m) => m?.role === "system");
  const messages: IncomingMessage[] = hasSystem
    ? incomingMessages
    : [{ role: "system", content: ORBIT_ZERO_SYSTEM_PROMPT }, ...incomingMessages];

  try {
    const ollamaRes = await fetch(`${host}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: true,
        messages,
      }),
      signal: req.signal,
    });

    if (!ollamaRes.ok || !ollamaRes.body) {
      const details = await ollamaRes.text();
      return Response.json(
        {
          error: "Ollama request failed",
          status: ollamaRes.status,
          details: details.slice(0, 12_000),
        },
        { status: 502 },
      );
    }

    return new Response(ollamaRes.body, {
      status: 200,
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    const message = (e as Error)?.message ?? "Unknown error";
    return Response.json(
      {
        error: "Failed to reach Ollama",
        host,
        model,
        details: message,
      },
      { status: 502 },
    );
  }
}
