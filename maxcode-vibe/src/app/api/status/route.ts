import { ORBIT_ZERO_DEFAULT_MODEL } from "@/lib/orbit-zero";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function normalizeHost(raw: string): string {
  const host = raw.trim().replace(/\/+$/, "");
  return host || "http://127.0.0.1:11434";
}

export async function GET() {
  const host = normalizeHost(process.env.OLLAMA_HOST ?? "http://127.0.0.1:11434");

  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 1800);

  try {
    const res = await fetch(`${host}/api/tags`, { signal: ac.signal, cache: "no-store" });
    if (!res.ok) {
      return Response.json(
        { ok: false, host, error: `Ollama responded with ${res.status}` },
        { status: 200 },
      );
    }

    const json: unknown = await res.json();
    const modelsRaw = isRecord(json) ? json.models : undefined;
    const models =
      Array.isArray(modelsRaw) && modelsRaw.length
        ? modelsRaw
            .map((m) => (isRecord(m) && typeof m.name === "string" ? m.name : ""))
            .filter(Boolean)
        : undefined;

    return Response.json({ ok: true, host, models }, { status: 200 });
  } catch (e) {
    return Response.json(
      {
        ok: false,
        host,
        error:
          (e as Error)?.message ??
          `Could not connect to Ollama at ${host}. Pull ${ORBIT_ZERO_DEFAULT_MODEL} first.`,
      },
      { status: 200 },
    );
  } finally {
    clearTimeout(t);
  }
}
