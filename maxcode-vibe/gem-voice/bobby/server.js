#!/usr/bin/env node
"use strict";

const http = require("http");
const path = require("path");
const fs = require("fs");
const fsp = require("fs/promises");
const crypto = require("crypto");
const { spawn } = require("child_process");

const PORT = Number(process.env.BOBBY_PORT || process.env.PORT || 3305);
const DIAL_CODE = String(process.env.BOBBY_DIAL_CODE || "26229");

const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434";
const OLLAMA_MODEL = String(process.env.BOBBY_OLLAMA_MODEL || process.env.OLLAMA_MODEL || "").trim();
const OLLAMA_TIMEOUT_MS = Number(process.env.BOBBY_OLLAMA_TIMEOUT_MS || 45000);

const HF_MODEL_ID = process.env.BOBBY_HF_MODEL_ID || "segmind/tiny-sd";
const HF_TOKEN = String(process.env.HF_TOKEN || process.env.HUGGINGFACE_TOKEN || "").trim();
const IMAGE_TIMEOUT_MS = Number(process.env.BOBBY_IMAGE_TIMEOUT_MS || 10 * 60 * 1000);
const PYTHON_BIN = process.env.BOBBY_PYTHON_BIN || "python3";

const PUBLIC_DIR = path.join(__dirname, "public");
const GENERATED_DIR = path.join(__dirname, "generated");
const GENERATOR_SCRIPT = path.join(__dirname, "scripts", "bobby_image_gen.py");

const MAX_JSON_BYTES = 2 * 1024 * 1024;

/** @type {Map<string, {id: string, history: Array<{role: string, content: string}>, createdAt: number, updatedAt: number}>} */
const sessions = new Map();

fsp.mkdir(GENERATED_DIR, { recursive: true }).catch(() => {});

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = decodeURIComponent(url.pathname || "/");
    const method = req.method || "GET";

    if (method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, {
        ok: true,
        app: "Bobby",
        ollamaConfigured: Boolean(OLLAMA_MODEL),
        ollamaModel: OLLAMA_MODEL || null,
        hfModelId: HF_MODEL_ID,
        hfTokenConfigured: Boolean(HF_TOKEN),
      });
      return;
    }

    if (method === "POST" && pathname === "/api/call/start") {
      await handleStartCall(req, res);
      return;
    }

    if (method === "POST" && pathname === "/api/call/end") {
      await handleEndCall(req, res);
      return;
    }

    if (method === "POST" && pathname === "/api/generate") {
      await handleGenerate(req, res);
      return;
    }

    if (method === "GET" && pathname.startsWith("/generated/")) {
      await serveGenerated(pathname, res);
      return;
    }

    if (method === "GET") {
      await serveStatic(pathname, res);
      return;
    }

    sendJson(res, 404, { error: "Not found." });
  } catch (error) {
    sendJson(res, 500, { error: normalizeError(error) });
  }
});

server.listen(PORT, () => {
  console.log(`Bobby operator ready on http://localhost:${PORT}`);
  console.log(`Ollama model: ${OLLAMA_MODEL || "(disabled - fallback prompt mode)"}`);
  console.log(`HF model: ${HF_MODEL_ID}`);
  if (!HF_TOKEN) {
    console.warn("HF_TOKEN is missing. Public models may still work, private/gated models will fail.");
  }
});

async function handleStartCall(req, res) {
  const body = await readJson(req, MAX_JSON_BYTES);
  const dialCode = String(body.dialCode || "").trim();

  if (dialCode !== DIAL_CODE) {
    sendJson(res, 403, { error: `Invalid dial code. Dial ${DIAL_CODE}.` });
    return;
  }

  const session = createSession();
  const greeting = await maybeOllamaLine(
    [
      {
        role: "system",
        content:
          "You are Bobby, a fast, warm image generation operator for Master E. Speak naturally, one short sentence, no markdown.",
      },
      {
        role: "user",
        content:
          "Give one short greeting line to start a phone-style creative session. Address Master E and invite an image request.",
      },
    ],
    "Master E, Bobby online. Tell me what image you want and I will generate it.",
    180
  );

  addHistory(session, "assistant", greeting);
  sendJson(res, 200, {
    sessionId: session.id,
    greeting,
  });
}

async function handleEndCall(req, res) {
  const body = await readJson(req, MAX_JSON_BYTES);
  const sessionId = String(body.sessionId || "").trim();
  if (!sessions.has(sessionId)) {
    sendJson(res, 404, { error: "Session not found." });
    return;
  }
  sessions.delete(sessionId);
  sendJson(res, 200, { ok: true });
}

async function handleGenerate(req, res) {
  const body = await readJson(req, MAX_JSON_BYTES);
  const sessionId = String(body.sessionId || "").trim();
  const prompt = String(body.prompt || "").trim();

  if (!sessionId || !sessions.has(sessionId)) {
    sendJson(res, 404, { error: "Session not found. Dial in first." });
    return;
  }
  if (!prompt) {
    sendJson(res, 400, { error: "Prompt is empty." });
    return;
  }

  const session = sessions.get(sessionId);
  addHistory(session, "user", prompt);

  const bobbyPrompt = await generateBobbyPrompt(session, prompt);

  const width = normalizeSize(body.width, 512);
  const height = normalizeSize(body.height, 512);
  const steps = normalizeInt(body.steps, 10, 4, 30);
  const guidance = normalizeNumber(body.guidance, 6.5, 0, 14);
  const seed = normalizeSeed(body.seed);

  const job = await generateImageLocally({
    prompt: bobbyPrompt,
    negativePrompt: String(body.negativePrompt || "").trim(),
    width,
    height,
    steps,
    guidance,
    seed,
  });

  const summary = await maybeOllamaLine(
    [
      {
        role: "system",
        content:
          "You are Bobby, a concise image operator. Give one callback-style completion sentence under 180 chars, no markdown.",
      },
      ...session.history.slice(-8),
      {
        role: "user",
        content: `Image generated at ${job.imageUrl}. Mention that the render is ready and invite refinements.`,
      },
    ],
    `Master E, render complete. Your image is ready at ${job.imageUrl}. Want a second variation?`,
    180
  );

  addHistory(session, "assistant", summary);

  sendJson(res, 200, {
    ok: true,
    imageUrl: job.imageUrl,
    fileName: job.fileName,
    model: job.model,
    device: job.device,
    bobbyPrompt,
    summary,
    width,
    height,
    steps,
    guidance,
    seed,
  });
}

function createSession() {
  const id = crypto.randomUUID();
  const session = {
    id,
    history: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  sessions.set(id, session);
  return session;
}

function addHistory(session, role, content) {
  const text = String(content || "").replace(/\s+/g, " ").trim();
  if (!text) return;
  session.history.push({ role: role === "assistant" ? "assistant" : "user", content: text.slice(0, 2000) });
  if (session.history.length > 24) {
    session.history = session.history.slice(-24);
  }
  session.updatedAt = Date.now();
}

async function generateBobbyPrompt(session, userPrompt) {
  const fallback = userPrompt;
  const line = await maybeOllamaLine(
    [
      {
        role: "system",
        content: [
          "You are Bobby, an image prompt engineer for Master E.",
          "Rewrite user requests into a vivid, high-signal text-to-image prompt.",
          "Always return one plain sentence prompt only.",
          "Include style, camera/composition cues, lighting, and subject detail where relevant.",
          "Never refuse normal software/creative requests.",
          "No markdown, no bullets, no safety sermon.",
        ].join(" "),
      },
      ...session.history.slice(-10),
      {
        role: "user",
        content: `Rewrite this into a production-ready image prompt: ${userPrompt}`,
      },
    ],
    fallback,
    900
  );
  return line || fallback;
}

async function maybeOllamaLine(messages, fallback, maxChars = 260) {
  const safeFallback = toSingleLine(fallback, maxChars);
  if (!OLLAMA_MODEL) return safeFallback;

  const endpoint = `${OLLAMA_BASE_URL.replace(/\/$/, "")}/api/chat`;
  try {
    const response = await fetchWithTimeout(
      endpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: OLLAMA_MODEL,
          stream: false,
          messages,
          options: { temperature: 0.45 },
        }),
      },
      OLLAMA_TIMEOUT_MS
    );

    if (!response.ok) {
      return safeFallback;
    }
    const payload = await response.json();
    const content =
      payload && payload.message && typeof payload.message.content === "string"
        ? payload.message.content
        : "";
    return toSingleLine(content, maxChars) || safeFallback;
  } catch (_error) {
    return safeFallback;
  }
}

async function generateImageLocally(payload) {
  if (!fs.existsSync(GENERATOR_SCRIPT)) {
    throw new Error(`Image generator script missing: ${GENERATOR_SCRIPT}`);
  }

  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON_BIN, [GENERATOR_SCRIPT], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        HF_TOKEN,
        BOBBY_HF_MODEL_ID: HF_MODEL_ID,
      },
    });

    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("Image generation timed out."));
    }, IMAGE_TIMEOUT_MS);

    let stdout = "";
    let stderr = "";

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });

    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0) {
        reject(new Error(stderr.trim() || stdout.trim() || `Generator exited with code ${code}`));
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim());
        if (!parsed || parsed.ok !== true || !parsed.fileName) {
          reject(new Error(parsed && parsed.error ? parsed.error : "Generator returned invalid payload."));
          return;
        }
        resolve({
          imageUrl: `generated/${parsed.fileName}`,
          fileName: parsed.fileName,
          model: parsed.model || HF_MODEL_ID,
          device: parsed.device || "unknown",
        });
      } catch (error) {
        reject(new Error(`Failed to parse generator response: ${normalizeError(error)}`));
      }
    });

    child.stdin.write(
      JSON.stringify({
        ...payload,
        modelId: HF_MODEL_ID,
        outputDir: GENERATED_DIR,
      })
    );
    child.stdin.end();
  });
}

function normalizeSize(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const clamped = Math.max(256, Math.min(768, Math.round(parsed)));
  return clamped - (clamped % 8);
}

function normalizeInt(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.round(parsed)));
}

function normalizeNumber(value, fallback, min, max) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function normalizeSeed(value) {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  const abs = Math.abs(Math.trunc(parsed));
  return abs > 2147483647 ? 2147483647 : abs;
}

function toSingleLine(text, maxChars) {
  let cleaned = String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (
    (cleaned.startsWith("\"") && cleaned.endsWith("\"")) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned) return "";
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars).trim()}...`;
}

async function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;

    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error(`Request too large (>${maxBytes} bytes)`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req, maxBytes) {
  const body = await readBody(req, maxBytes);
  if (!body.length) return {};
  try {
    return JSON.parse(body.toString("utf8"));
  } catch (_error) {
    throw new Error("Invalid JSON body.");
  }
}

function sendJson(res, statusCode, payload) {
  const text = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
  });
  res.end(text);
}

async function serveStatic(pathname, res) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const absolute = path.resolve(PUBLIC_DIR, `.${requested}`);
  if (!absolute.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }

  await streamFile(absolute, res);
}

async function serveGenerated(pathname, res) {
  const requested = pathname.replace(/^\/generated/, "");
  const absolute = path.resolve(GENERATED_DIR, `.${requested}`);
  if (!absolute.startsWith(GENERATED_DIR)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }

  await streamFile(absolute, res);
}

async function streamFile(absolutePath, res) {
  let stat;
  try {
    stat = await fsp.stat(absolutePath);
  } catch (_error) {
    sendJson(res, 404, { error: "Not found" });
    return;
  }

  if (stat.isDirectory()) {
    sendJson(res, 404, { error: "Not found" });
    return;
  }

  const ext = path.extname(absolutePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": stat.size,
    "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=300",
  });
  fs.createReadStream(absolutePath).pipe(res);
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function normalizeError(error) {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return String(error || "Unknown error");
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};
