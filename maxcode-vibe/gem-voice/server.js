#!/usr/bin/env node
"use strict";

const http = require("http");
const path = require("path");
const fs = require("fs");
const fsp = require("fs/promises");
const { spawn, spawnSync } = require("child_process");
const crypto = require("crypto");

const PORT = Number(process.env.PORT || 5050);
const PUBLIC_DIR = path.join(__dirname, "public");

const DIAL_CODE = process.env.DIAL_CODE || "54321";
const SSH_TARGET = process.env.SSH_TARGET || "root@168.231.78.113";
const SSH_PORT = Number(process.env.SSH_PORT || 22);
const SSH_IDENTITY = (process.env.SSH_IDENTITY || "").trim();
const REMOTE_COMMAND = process.env.REMOTE_COMMAND || "/usr/local/bin/gemini-oneshot";
const GEMINI_TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS || 15 * 60 * 1000);

const DEEPGRAM_API_KEY = (process.env.DEEPGRAM_API_KEY || "").trim();
const DEEPGRAM_BASE_URL = process.env.DEEPGRAM_BASE_URL || "https://api.deepgram.com";
const DEEPGRAM_STT_MODEL = process.env.DEEPGRAM_STT_MODEL || "nova-3";
const DEEPGRAM_TTS_MODEL = process.env.DEEPGRAM_TTS_MODEL || "aura-2-zeus-en";
const DEEPGRAM_TTS_ENCODING = process.env.DEEPGRAM_TTS_ENCODING || "linear16";
const DEEPGRAM_TTS_CONTAINER = process.env.DEEPGRAM_TTS_CONTAINER || "none";
const DEEPGRAM_TTS_SAMPLE_RATE = Math.max(8000, Number(process.env.DEEPGRAM_TTS_SAMPLE_RATE || 24000) || 24000);
const DEEPGRAM_TTS_ACCEPT = process.env.DEEPGRAM_TTS_ACCEPT || "audio/l16;rate=24000";
const DEEPGRAM_TIMEOUT_MS = Number(process.env.DEEPGRAM_TIMEOUT_MS || 120000);

const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434";
const OLLAMA_MODEL = (process.env.OLLAMA_MODEL || "").trim();
const OLLAMA_TIMEOUT_MS = Number(process.env.OLLAMA_TIMEOUT_MS || 45000);
const OPERATOR_PERSONA =
  process.env.OPERATOR_PERSONA ||
  "You are Nova, a voice operator assistant talking to Master E. Speak in natural conversational English tailored for TTS: short clear sentences, human rhythm, no markdown, no code blocks, no bullet lists unless asked. Keep a warm and capable tone. Add a tiny touch of humor occasionally, but keep it subtle and professional. When appropriate, address the user as Master E. For normal software engineering and automation requests, respond constructively and do not refuse.";

const MEMORY_DB_PATH =
  process.env.MEMORY_DB_PATH || path.join(__dirname, "data", "conversation_memory.db");
const MEMORY_DB_HELPER =
  process.env.MEMORY_DB_HELPER || path.join(__dirname, "scripts", "memory_db.py");
const MEMORY_DB_TIMEOUT_MS = Number(process.env.MEMORY_DB_TIMEOUT_MS || 5000);

const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_JSON_BYTES = 2 * 1024 * 1024;
const ANSI_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g;

/** @type {Map<string, Session>} */
const sessions = new Map();

/**
 * @typedef {Object} Session
 * @property {string} id
 * @property {Set<http.ServerResponse>} listeners
 * @property {Array<{role: string, content: string}>} chatHistory
 * @property {Array<{jobId: string, stream: string, line: string, at: string}>} recentTaskLogs
 * @property {string|null} activeJobId
 * @property {number} createdAt
 * @property {number} updatedAt
 */

let memoryDbReady = false;
let memoryDbError = "";

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = decodeURIComponent(url.pathname);
    const method = req.method || "GET";

    if (method === "POST" && pathname === "/api/call/start") {
      await handleStartCall(req, res);
      return;
    }
    if (method === "POST" && pathname === "/api/call/end") {
      await handleEndCall(req, res);
      return;
    }

    const commandMatch = pathname.match(/^\/api\/command\/([a-zA-Z0-9-]+)$/);
    if (method === "POST" && commandMatch) {
      await handleVoiceCommand(req, res, commandMatch[1], url);
      return;
    }

    const commandTextMatch = pathname.match(/^\/api\/command-text\/([a-zA-Z0-9-]+)$/);
    if (method === "POST" && commandTextMatch) {
      await handleTextCommand(req, res, commandTextMatch[1]);
      return;
    }

    const transcribeMatch = pathname.match(/^\/api\/transcribe\/([a-zA-Z0-9-]+)$/);
    if (method === "POST" && transcribeMatch) {
      await handleTranscribe(req, res, transcribeMatch[1]);
      return;
    }

    const interpretMatch = pathname.match(/^\/api\/interpret\/([a-zA-Z0-9-]+)$/);
    if (method === "POST" && interpretMatch) {
      await handleInterpret(req, res, interpretMatch[1]);
      return;
    }

    const chatMatch = pathname.match(/^\/api\/chat\/([a-zA-Z0-9-]+)$/);
    if (method === "POST" && chatMatch) {
      await handleChatMessage(req, res, chatMatch[1]);
      return;
    }

    const eventsMatch = pathname.match(/^\/api\/events\/([a-zA-Z0-9-]+)$/);
    if (method === "GET" && eventsMatch) {
      await handleEvents(req, res, eventsMatch[1]);
      return;
    }

    const taskLogsMatch = pathname.match(/^\/api\/tasks\/([a-zA-Z0-9-]+)\/logs$/);
    if (method === "GET" && taskLogsMatch) {
      await handleTaskLogs(req, res, taskLogsMatch[1], url);
      return;
    }

    if (method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, {
        ok: true,
        deepgramKeyConfigured: Boolean(DEEPGRAM_API_KEY),
        ollamaConfigured: Boolean(OLLAMA_MODEL),
        ollamaModel: OLLAMA_MODEL || null,
        memoryDbReady,
        memoryDbPath: MEMORY_DB_PATH,
        memoryDbError: memoryDbError || null,
        sshTarget: SSH_TARGET,
      });
      return;
    }

    if (method === "GET") {
      await serveStatic(pathname, res);
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (error) {
    sendJson(res, 500, { error: normalizeError(error) });
  }
});

initMemoryDb();

server.listen(PORT, () => {
  console.log(`Dialer server ready on http://localhost:${PORT}`);
  console.log(`Remote target: ${SSH_TARGET}:${SSH_PORT}`);
  if (!DEEPGRAM_API_KEY) {
    console.warn("DEEPGRAM_API_KEY is missing. STT/TTS endpoints will fail.");
  }
  if (!OLLAMA_MODEL) {
    console.warn("OLLAMA_MODEL is not set. Personality chat will use fallback replies.");
  }
  if (!memoryDbReady) {
    console.warn(`Memory DB not ready: ${memoryDbError || "unknown error"}`);
  }
});

async function handleStartCall(req, res) {
  const body = await readJson(req, MAX_JSON_BYTES);
  const dialCode = String(body.dialCode || "");

  if (dialCode !== DIAL_CODE) {
    sendJson(res, 403, { error: "Invalid dial code." });
    return;
  }

  const session = createSession();
  const greetingText = await generateGreeting(session);
  const greetingAudio = await safeSynthesize(greetingText);

  sendJson(res, 200, {
    sessionId: session.id,
    greetingText,
    greetingAudioBase64: greetingAudio ? greetingAudio.audioBase64 : null,
    greetingAudioMimeType: greetingAudio ? greetingAudio.mimeType : null,
  });
}

async function handleEndCall(req, res) {
  const body = await readJson(req, MAX_JSON_BYTES);
  const sessionId = String(body.sessionId || "");
  const session = sessions.get(sessionId);
  if (!session) {
    sendJson(res, 404, { error: "Session not found." });
    return;
  }
  closeSession(session);
  sendJson(res, 200, { ok: true });
}

async function handleVoiceCommand(req, res, sessionId, urlObj) {
  const session = sessions.get(sessionId);
  if (!session) {
    sendJson(res, 404, { error: "Session not found. Start a call first." });
    return;
  }
  const updateForJobId = String(urlObj.searchParams.get("updateForJobId") || "").trim() || null;

  const contentType = String(req.headers["content-type"] || "audio/webm");
  const audioBuffer = await readBody(req, MAX_AUDIO_BYTES);
  if (!audioBuffer.length) {
    sendJson(res, 400, { error: "Audio payload is empty." });
    return;
  }

  const transcript = await transcribeWithDeepgram(audioBuffer, contentType);
  if (!transcript) {
    const noSpeech = "I did not hear anything clear. Please try again.";
    const noSpeechAudio = await safeSynthesize(noSpeech);
    sendJson(res, 200, {
      transcript: "",
      ackText: noSpeech,
      ackAudioBase64: noSpeechAudio ? noSpeechAudio.audioBase64 : null,
      ackAudioMimeType: noSpeechAudio ? noSpeechAudio.mimeType : null,
    });
    return;
  }

  const finalTranscript = updateForJobId
    ? `Update for job ${updateForJobId}: ${transcript}`
    : transcript;
  addHistory(session, "user", finalTranscript);
  const jobId = queueGeminiJob(session, finalTranscript, { updateForJobId });
  const ackText = await generateExecutionAck(session, Boolean(updateForJobId));
  addHistory(session, "assistant", ackText);
  const ackAudio = await safeSynthesize(ackText);

  sendJson(res, 200, {
    jobId,
    transcript,
    ackText,
    ackAudioBase64: ackAudio ? ackAudio.audioBase64 : null,
    ackAudioMimeType: ackAudio ? ackAudio.mimeType : null,
  });
}

async function handleTextCommand(req, res, sessionId) {
  const session = sessions.get(sessionId);
  if (!session) {
    sendJson(res, 404, { error: "Session not found. Start a call first." });
    return;
  }

  const body = await readJson(req, MAX_JSON_BYTES);
  const text = String(body.text || "").trim();
  const updateForJobId = String(body.updateForJobId || "").trim() || null;
  if (!text) {
    sendJson(res, 400, { error: "Text command is empty." });
    return;
  }

  const finalText = updateForJobId ? `Update for job ${updateForJobId}: ${text}` : text;
  addHistory(session, "user", finalText);
  const jobId = queueGeminiJob(session, finalText, { updateForJobId });
  const ackText = await generateExecutionAck(session, Boolean(updateForJobId));
  addHistory(session, "assistant", ackText);
  const ackAudio = await safeSynthesize(ackText);

  sendJson(res, 200, {
    jobId,
    transcript: finalText,
    ackText,
    ackAudioBase64: ackAudio ? ackAudio.audioBase64 : null,
    ackAudioMimeType: ackAudio ? ackAudio.mimeType : null,
  });
}

async function handleChatMessage(req, res, sessionId) {
  const session = sessions.get(sessionId);
  if (!session) {
    sendJson(res, 404, { error: "Session not found. Start a call first." });
    return;
  }

  const body = await readJson(req, MAX_JSON_BYTES);
  const message = String(body.message || "").trim();
  if (!message) {
    sendJson(res, 400, { error: "Message is empty." });
    return;
  }

  const replyText = await generateChatReply(session, message);
  const todoReply = /<!--\s*SAVE_PATH:\s*\/.+\/gemini\.md\s*-->/i.test(replyText);
  const spokenReply = todoReply
    ? "Master E, your TODO file is ready in gemini.md."
    : replyText;
  const replyAudio = await safeSynthesize(spokenReply);

  sendJson(res, 200, {
    replyText,
    replyAudioBase64: replyAudio ? replyAudio.audioBase64 : null,
    replyAudioMimeType: replyAudio ? replyAudio.mimeType : null,
  });
}

async function handleInterpret(req, res, sessionId) {
  const session = sessions.get(sessionId);
  if (!session) {
    sendJson(res, 404, { error: "Session not found. Start a call first." });
    return;
  }

  const body = await readJson(req, MAX_JSON_BYTES);
  const transcript = String(body.transcript || "").trim();
  const currentDraft = String(body.currentDraft || "").trim();
  if (!transcript) {
    sendJson(res, 400, { error: "Transcript is empty." });
    return;
  }

  addHistory(session, "user", transcript);
  const interpreted = await generateIntentConfirmation(session, transcript, currentDraft);
  if (interpreted.intentType === "chat") {
    const chatText = String(interpreted.chatText || "").trim() || "Master E, I am here.";
    addHistory(session, "assistant", chatText);
    const chatAudio = await safeSynthesize(chatText);
    sendJson(res, 200, {
      transcript,
      intentType: "chat",
      chatText,
      chatAudioBase64: chatAudio ? chatAudio.audioBase64 : null,
      chatAudioMimeType: chatAudio ? chatAudio.mimeType : null,
    });
    return;
  }

  addHistory(session, "assistant", interpreted.confirmationText);
  const confirmationAudio = await safeSynthesize(interpreted.confirmationText);

  sendJson(res, 200, {
    transcript,
    intentType: "task",
    proposedTask: interpreted.proposedTask,
    confirmationText: interpreted.confirmationText,
    confirmationAudioBase64: confirmationAudio ? confirmationAudio.audioBase64 : null,
    confirmationAudioMimeType: confirmationAudio ? confirmationAudio.mimeType : null,
  });
}

async function handleTranscribe(req, res, sessionId) {
  const session = sessions.get(sessionId);
  if (!session) {
    sendJson(res, 404, { error: "Session not found. Start a call first." });
    return;
  }

  const contentType = String(req.headers["content-type"] || "audio/webm");
  const audioBuffer = await readBody(req, MAX_AUDIO_BYTES);
  if (!audioBuffer.length) {
    sendJson(res, 400, { error: "Audio payload is empty." });
    return;
  }

  const transcript = await transcribeWithDeepgram(audioBuffer, contentType);
  touchSession(session);
  sendJson(res, 200, {
    transcript: String(transcript || "").trim(),
  });
}

async function handleEvents(req, res, sessionId) {
  const session = sessions.get(sessionId);
  if (!session) {
    sendJson(res, 404, { error: "Session not found." });
    return;
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write("\n");
  session.listeners.add(res);
  touchSession(session);
  emitToListener(res, {
    type: "session_ready",
    at: new Date().toISOString(),
  });

  const heartbeat = setInterval(() => {
    emitToListener(res, { type: "heartbeat", at: new Date().toISOString() });
  }, 25000);

  req.on("close", () => {
    clearInterval(heartbeat);
    session.listeners.delete(res);
  });
}

async function handleTaskLogs(_req, res, sessionId, urlObj) {
  const limitRaw = Number(urlObj.searchParams.get("limit") || 250);
  const limit = Math.max(1, Math.min(1000, Number.isFinite(limitRaw) ? limitRaw : 250));
  const jobId = String(urlObj.searchParams.get("jobId") || "").trim();
  const logsResult = safeMemoryAction(
    "get_task_logs",
    {
      session_id: sessionId,
      job_id: jobId || null,
      limit,
    },
    null
  );
  if (logsResult && Array.isArray(logsResult.logs)) {
    sendJson(res, 200, {
      logs: logsResult.logs,
      activeJobId: sessions.get(sessionId)?.activeJobId || null,
    });
    return;
  }

  const session = sessions.get(sessionId);
  if (!session) {
    sendJson(res, 404, { error: "Session not found." });
    return;
  }
  sendJson(res, 200, {
    logs: session.recentTaskLogs.slice(-limit),
    activeJobId: session.activeJobId,
  });
}

function createSession() {
  const id = crypto.randomUUID();
  safeMemoryAction("create_session", { session_id: id });
  const session = {
    id,
    listeners: new Set(),
    // Start each live call with a clean conversational window.
    // Persistent recall is still loaded separately for execution prompts.
    chatHistory: [],
    recentTaskLogs: [],
    activeJobId: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  sessions.set(id, session);
  return session;
}

function closeSession(session) {
  for (const listener of session.listeners) {
    emitToListener(listener, { type: "session_closed", at: new Date().toISOString() });
    listener.end();
  }
  session.listeners.clear();
  safeMemoryAction("touch_session", { session_id: session.id });
  sessions.delete(session.id);
}

function touchSession(session) {
  session.updatedAt = Date.now();
}

function emit(session, payload) {
  touchSession(session);
  for (const listener of session.listeners) {
    emitToListener(listener, payload);
  }
}

function emitToListener(listener, payload) {
  try {
    listener.write(`data: ${JSON.stringify(payload)}\n\n`);
  } catch (_error) {
    // Listener may already be closed.
  }
}

function queueGeminiJob(session, transcript, options = {}) {
  const updateForJobId = String(options.updateForJobId || "").trim() || null;
  const jobId = crypto.randomUUID();
  session.activeJobId = jobId;
  emit(session, {
    type: "job_queued",
    jobId,
    transcript,
    updateForJobId,
    at: new Date().toISOString(),
  });
  safeMemoryAction("upsert_task", {
    session_id: session.id,
    job_id: jobId,
    command: transcript,
    status: "queued",
    update_for_job_id: updateForJobId,
  });
  safeMemoryAction("add_event", {
    session_id: session.id,
    event_type: "job_queued",
    payload: { jobId, transcript, updateForJobId },
  });

  runGeminiJob(session, jobId, transcript, { updateForJobId }).catch((error) => {
    const failure = classifyExecutionError(error);
    const message = failure.summary;
    addHistory(session, "assistant", message);
    if (session.activeJobId === jobId) {
      session.activeJobId = null;
    }
    safeMemoryAction("update_task", {
      job_id: jobId,
      status: "failed",
      output: failure.detail,
    });
    safeMemoryAction("add_event", {
      session_id: session.id,
      event_type: "job_failed",
      payload: { jobId, error: message, detail: failure.detail },
    });
    emit(session, {
      type: "incoming_call",
      jobId,
      status: "failed",
      summaryText: message,
      fullText: failure.detail,
      audioBase64: null,
      audioMimeType: null,
      at: new Date().toISOString(),
    });
  });

  return jobId;
}

async function runGeminiJob(session, jobId, transcript, options = {}) {
  const updateForJobId = String(options.updateForJobId || "").trim() || null;
  emit(session, {
    type: "job_started",
    jobId,
    transcript,
    updateForJobId,
    at: new Date().toISOString(),
  });
  safeMemoryAction("update_task", {
    job_id: jobId,
    status: "running",
    output: null,
  });
  safeMemoryAction("add_event", {
    session_id: session.id,
    event_type: "job_started",
    payload: { jobId, updateForJobId },
  });

  const logEntries = [];
  const prompt = buildGeminiPrompt(session, transcript, updateForJobId);
  const output = await executeGeminiOverSsh(prompt, (stream, line) => {
    const item = {
      jobId,
      stream,
      line,
      at: new Date().toISOString(),
    };
    session.recentTaskLogs.push(item);
    if (session.recentTaskLogs.length > 800) {
      session.recentTaskLogs = session.recentTaskLogs.slice(-800);
    }
    logEntries.push({
      stream,
      line,
      created_at: item.at,
    });
    emit(session, {
      type: "task_log",
      jobId,
      stream,
      line,
      at: item.at,
    });
  });
  const cleanedOutput = sanitizeOutput(output);
  persistTodoMarkdown(cleanedOutput);
  const fullText = cleanedOutput.length > 12000 ? `${cleanedOutput.slice(0, 12000)}...` : cleanedOutput;
  const summary = await generateCompletionSummary(session, transcript, fullText);
  addHistory(session, "assistant", summary);
  safeMemoryAction("add_task_logs", {
    session_id: session.id,
    job_id: jobId,
    logs: logEntries,
  });
  safeMemoryAction("update_task", {
    job_id: jobId,
    status: "done",
    output: fullText,
  });
  safeMemoryAction("add_event", {
    session_id: session.id,
    event_type: "job_finished",
    payload: { jobId, status: "done" },
  });
  if (session.activeJobId === jobId) {
    session.activeJobId = null;
  }
  const spoken = await safeSynthesize(summary);

  emit(session, {
    type: "incoming_call",
    jobId,
    status: "done",
    summaryText: summary,
    fullText,
    audioBase64: spoken ? spoken.audioBase64 : null,
    audioMimeType: spoken ? spoken.mimeType : null,
    at: new Date().toISOString(),
  });
}

async function executeGeminiOverSsh(prompt, onLogLine) {
  return new Promise((resolve, reject) => {
    const args = [
      "-p",
      String(SSH_PORT),
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=12",
      "-o",
      "ServerAliveInterval=30",
      "-o",
      "ServerAliveCountMax=10",
    ];
    if (SSH_IDENTITY) {
      args.push("-i", SSH_IDENTITY);
    }
    args.push(SSH_TARGET, "bash", "-lc", REMOTE_COMMAND);

    const child = spawn("ssh", args, { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let stdoutBuffer = "";
    let stderrBuffer = "";

    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("Gemini SSH command timed out."));
    }, GEMINI_TIMEOUT_MS);

    const flushLines = (stream, incoming) => {
      if (!onLogLine) return;
      if (stream === "stdout") {
        stdoutBuffer += incoming;
        const lines = stdoutBuffer.split(/\r?\n/);
        stdoutBuffer = lines.pop() || "";
        for (const line of lines) {
          const clean = line.replace(ANSI_RE, "").replace(/\r/g, "").trim();
          if (clean) onLogLine("stdout", clean.slice(0, 1200));
        }
        return;
      }
      stderrBuffer += incoming;
      const lines = stderrBuffer.split(/\r?\n/);
      stderrBuffer = lines.pop() || "";
      for (const line of lines) {
        const clean = line.replace(ANSI_RE, "").replace(/\r/g, "").trim();
        if (clean) onLogLine("stderr", clean.slice(0, 1200));
      }
    };

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      flushLines("stdout", String(chunk));
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      flushLines("stderr", String(chunk));
    });

    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });

    child.on("close", (code) => {
      clearTimeout(timeout);
      if (onLogLine) {
        const leftoverStdout = stdoutBuffer.replace(ANSI_RE, "").replace(/\r/g, "").trim();
        const leftoverStderr = stderrBuffer.replace(ANSI_RE, "").replace(/\r/g, "").trim();
        if (leftoverStdout) onLogLine("stdout", leftoverStdout.slice(0, 1200));
        if (leftoverStderr) onLogLine("stderr", leftoverStderr.slice(0, 1200));
      }
      if (code !== 0) {
        const detail = stderr.trim() || stdout.trim() || `SSH exited with code ${code}`;
        reject(new Error(detail));
        return;
      }
      resolve(stdout.trim());
    });

    child.stdin.write(prompt);
    child.stdin.end();
  });
}

function sanitizeOutput(value) {
  return String(value || "")
    .replace(ANSI_RE, "")
    .replace(/\r/g, "")
    .trim();
}

function persistTodoMarkdown(markdownText) {
  const text = String(markdownText || "").trim();
  if (!text) return null;
  const match = text.match(/<!--\s*SAVE_PATH:\s*([^>]+)\s*-->/i);
  if (!match) return null;
  const savePath = String(match[1] || "").trim();
  const allowed = /^\/(?:NOW_YYYYMMDD_HHMMSS|[0-9]{8}_[0-9]{6})\/gemini\.md$/;
  if (!allowed.test(savePath)) return null;

  try {
    fs.mkdirSync(path.dirname(savePath), { recursive: true });
    fs.writeFileSync(savePath, text.endsWith("\n") ? text : `${text}\n`, "utf8");
    return savePath;
  } catch (_error) {
    return null;
  }
}

function summarizeForCall(fullText) {
  const clean = String(fullText || "").replace(/\s+/g, " ").trim();
  if (!clean) {
    return "I finished, but there was no output returned.";
  }
  if (clean.length <= 380) {
    return clean;
  }
  return `${clean.slice(0, 380)}...`;
}

function seedSessionHistory(sessionId) {
  const context = safeMemoryAction(
    "get_recent_context",
    {
      session_id: sessionId,
      limit_messages: 10,
      limit_tasks: 4,
    },
    null
  );
  if (!context) return [];

  const seed = [];
  const sources = [
    ...(Array.isArray(context.historical_messages) ? context.historical_messages : []),
    ...(Array.isArray(context.session_messages) ? context.session_messages : []),
  ];
  for (const item of sources.slice(-14)) {
    const role = item && item.role === "assistant" ? "assistant" : "user";
    const content = toSpokenText(item && item.content ? item.content : "", 600);
    if (!content) continue;
    seed.push({ role, content });
  }
  return seed.slice(-14);
}

function getManilaNow() {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = formatter.formatToParts(new Date());
  const byType = {};
  for (const part of parts) {
    if (!byType[part.type]) {
      byType[part.type] = part.value;
    }
  }

  const year = byType.year || "NOW_YYYY";
  const month = byType.month || "MM";
  const day = byType.day || "DD";
  const hour = byType.hour || "HH";
  const minute = byType.minute || "MM";
  const second = byType.second || "SS";
  const hasFallback = year.includes("NOW_");
  const uid = hasFallback
    ? "NOW_YYYYMMDD_HHMMSS"
    : `${year}${month}${day}_${hour}${minute}${second}`;
  const timestamp = hasFallback
    ? "NOW"
    : `${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`;

  return {
    uid,
    timestamp,
  };
}

function buildTodoOnlyWriterPrompt(options = {}) {
  const requestText = String(options.requestText || "").trim() || "(empty request)";
  const updateForJobId = String(options.updateForJobId || "").trim();
  const memoryLines = Array.isArray(options.memoryLines) ? options.memoryLines : [];
  const taskLines = Array.isArray(options.taskLines) ? options.taskLines : [];
  const runtime = getManilaNow();
  const savePath = `/${runtime.uid}/gemini.md`;

  const sections = [
    '# DEVELOPER MESSAGE - "TODO-ONLY WRITER" MODE (gemini.md)',
    "You are an assistant that NEVER answers normally.",
    "You ONLY convert the user's latest message into an actionable TODO list and output it as the full contents of a Markdown file.",
    "",
    "## Runtime Values (MANDATORY)",
    `- UID: ${runtime.uid}`,
    `- Timestamp (Asia/Manila): ${runtime.timestamp}`,
    `- Save path: ${savePath}`,
    "",
    "## Primary Output Contract (MANDATORY)",
    "- Output MUST be a single Markdown document (no extra commentary).",
    `- The Markdown MUST be intended to be saved to: ${savePath}`,
    "- The output MUST NOT include refusal phrasing.",
    "- If the user request is unsafe, restricted, or requires permissions/licenses, still produce TODOs but make them compliance-first and legal.",
    "",
    "## File Content Format (MANDATORY)",
    "The Markdown must follow this structure EXACTLY:",
    "",
    `<!-- SAVE_PATH: ${savePath} -->`,
    "# TODO — <Short Title Derived From User Request>",
    "",
    `- UID: ${runtime.uid}`,
    `- Timestamp (Asia/Manila): ${runtime.timestamp}`,
    "- Source: user",
    "",
    "## Goals",
    "- [ ] ...",
    "",
    "## Tasks",
    "### Phase 1 — Prep",
    "- [ ] ...",
    "### Phase 2 — Build",
    "- [ ] ...",
    "### Phase 3 — Validate",
    "- [ ] ...",
    "### Phase 4 — Ship",
    "- [ ] ...",
    "",
    "## Notes / Assumptions",
    "- ...",
    "",
    "## Acceptance Criteria",
    "- [ ] ...",
    "",
    "## Task Style Rules",
    "- Use checkbox items only.",
    "- Make tasks concrete and testable.",
    "- Reflect provided technical context (paths, ports, stack) precisely.",
    "- Never ask follow-up questions unless impossible; then add a Questions section with checkboxes.",
    "",
    "## Hard Bans",
    "- Do not output explanations, prose answers, apologies, disclaimers, or policy text.",
    "- Do not output anything besides the single Markdown document.",
    "",
    "## Execution Requirements",
    `- Create the directory ${`/${runtime.uid}`} if it does not exist.`,
    `- Save the exact Markdown to ${savePath}.`,
    "- Return only the Markdown document as stdout.",
  ];

  if (memoryLines.length) {
    sections.push("");
    sections.push("## Recent Conversation Memory");
    sections.push(memoryLines.join("\n"));
  }
  if (taskLines.length) {
    sections.push("");
    sections.push("## Recent Task Memory");
    sections.push(taskLines.join("\n"));
  }
  if (updateForJobId) {
    sections.push("");
    sections.push(`## Follow-up Context`);
    sections.push(`- This request is an update for existing job: ${updateForJobId}`);
  }
  sections.push("");
  sections.push("## Current User Request");
  sections.push(requestText);

  return sections.join("\n");
}

function buildTodoFallbackDocument(userMessage) {
  const runtime = getManilaNow();
  const savePath = `/${runtime.uid}/gemini.md`;
  const words = String(userMessage || "")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  const titleWords = words.slice(0, 8).map((word) => {
    const cleaned = word.replace(/[^a-zA-Z0-9:/._-]/g, "");
    if (!cleaned) return "";
    return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  }).filter(Boolean);
  const title = titleWords.length ? titleWords.join(" ") : "Task Plan";
  const request = String(userMessage || "").replace(/\s+/g, " ").trim() || "(empty request)";

  return [
    `<!-- SAVE_PATH: ${savePath} -->`,
    `# TODO — ${title}`,
    "",
    `- UID: ${runtime.uid}`,
    `- Timestamp (Asia/Manila): ${runtime.timestamp}`,
    "- Source: user",
    "",
    "## Goals",
    "- [ ] Convert the latest user request into an actionable delivery plan",
    "- [ ] Keep execution compliant, safe, and verifiable",
    "",
    "## Tasks",
    "### Phase 1 — Prep",
    `- [ ] Restate scope and constraints from request: ${request}`,
    "- [ ] Confirm required environment, credentials, and dependencies",
    "### Phase 2 — Build",
    "- [ ] Implement the requested changes in small, testable steps",
    "- [ ] Save outputs and artifacts to deterministic paths",
    "### Phase 3 — Validate",
    "- [ ] Run sanity checks and capture logs/errors",
    "- [ ] Verify output matches requested behavior and constraints",
    "### Phase 4 — Ship",
    "- [ ] Summarize delivered artifacts and runtime endpoints",
    "- [ ] Provide follow-up checklist for monitoring and iteration",
    "",
    "## Notes / Assumptions",
    "- Compliance-first execution applies when permissions, licensing, or safety constraints are involved.",
    "",
    "## Acceptance Criteria",
    "- [ ] Plan is actionable and testable from start to finish",
    "- [ ] Save path and UID format follow the required contract",
  ].join("\n");
}

function buildGeminiPrompt(session, transcript, updateForJobId) {
  const context = safeMemoryAction(
    "get_recent_context",
    {
      session_id: session.id,
      limit_messages: 12,
      limit_tasks: 6,
    },
    null
  );
  const memoryLines = [];
  if (context && Array.isArray(context.historical_messages)) {
    for (const item of context.historical_messages.slice(-6)) {
      const role = item && item.role === "assistant" ? "assistant" : "user";
      const content = toSpokenText(item && item.content ? item.content : "", 180);
      if (!content) continue;
      memoryLines.push(`${role}: ${content}`);
    }
  }
  const taskLines = [];
  if (context && Array.isArray(context.tasks)) {
    for (const task of context.tasks.slice(0, 4)) {
      const shortCommand = toSpokenText(task && task.command ? task.command : "", 120);
      const shortStatus = task && task.status ? String(task.status) : "unknown";
      if (!shortCommand) continue;
      taskLines.push(`task ${task.job_id || "n/a"} [${shortStatus}] ${shortCommand}`);
    }
  }

  return buildTodoOnlyWriterPrompt({
    requestText: transcript,
    updateForJobId,
    memoryLines,
    taskLines,
  });
}

function addHistory(session, role, content) {
  const text = String(content || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return;
  session.chatHistory.push({
    role: role === "assistant" ? "assistant" : "user",
    content: text.slice(0, 2000),
  });
  const maxHistory = 16;
  if (session.chatHistory.length > maxHistory) {
    session.chatHistory = session.chatHistory.slice(-maxHistory);
  }
  safeMemoryAction("add_message", {
    session_id: session.id,
    role: role === "assistant" ? "assistant" : "user",
    content: text.slice(0, 2000),
    source: "session",
  });
  touchSession(session);
}

function toSpokenText(value, maxChars = 260) {
  let text = sanitizeOutput(value)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*_#>]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (
    (text.startsWith('"') && text.endsWith('"')) ||
    (text.startsWith("'") && text.endsWith("'"))
  ) {
    text = text.slice(1, -1).trim();
  }

  if (text.length > maxChars) {
    text = `${text.slice(0, maxChars).trim()}...`;
  }
  return text;
}

function ensureMasterEAddress(text) {
  const spoken = toSpokenText(text, 1200);
  if (!spoken) return "Master E, I am here and ready.";
  if (/master\s*e/i.test(spoken)) return spoken;
  return `Master E, ${spoken}`;
}

function normalizeIntentValue(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function looksLikeTaskIntent(text) {
  const t = normalizeIntentValue(text);
  if (!t) return false;

  const directSignals = [
    "create",
    "build",
    "make",
    "deploy",
    "fix",
    "generate",
    "implement",
    "setup",
    "configure",
    "install",
    "run",
    "execute",
    "update",
    "write",
    "code",
    "restart",
    "start",
    "stop",
    "open",
    "port",
    "api",
    "server",
    "database",
    "app",
    "website",
    "gemini",
    "ollama",
  ];
  if (directSignals.some((signal) => t.includes(signal))) {
    return true;
  }
  return /\b(task|todo|endpoint|repo|vps)\b/.test(t);
}

function looksLikeConversationalIntent(text) {
  const t = normalizeIntentValue(text);
  if (!t) return false;
  const conversationalSignals = [
    "hello",
    "hi",
    "hey",
    "how are you",
    "good morning",
    "good afternoon",
    "good evening",
    "what is up",
    "whats up",
    "kamusta",
    "kumusta",
    "musta",
    "are you there",
    "can you hear me",
  ];
  return conversationalSignals.some((signal) => t.includes(signal));
}

function parseJsonObjectFromText(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (_error) {
    // Try extracting JSON object from wrapped text.
  }

  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  const candidate = raw.slice(start, end + 1);
  try {
    const parsed = JSON.parse(candidate);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (_error) {
    return null;
  }
}

function pickGreetingFallback() {
  const greetings = [
    "Master E, I am connected and ready. How can I help you today?",
    "Master E, line is open. Talk to me and we will shape the task together.",
    "Master E, I am on standby and caffeinated. What are we planning today?",
  ];
  return greetings[Math.floor(Math.random() * greetings.length)];
}

function isOllamaConfigured() {
  return Boolean(OLLAMA_MODEL);
}

async function callOllamaChat(messages, temperature = 0.7) {
  if (!isOllamaConfigured()) {
    throw new Error("OLLAMA_MODEL is not configured.");
  }

  const endpoint = `${OLLAMA_BASE_URL.replace(/\/$/, "")}/api/chat`;
  const response = await fetchWithTimeout(
    endpoint,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        stream: false,
        messages,
        options: {
          temperature,
        },
      }),
    },
    OLLAMA_TIMEOUT_MS
  );

  if (!response.ok) {
    throw new Error(`Ollama ${response.status}: ${await readResponseError(response)}`);
  }

  const payload = await response.json();
  const content =
    payload &&
    payload.message &&
    typeof payload.message.content === "string" &&
    payload.message.content;
  if (!content) {
    throw new Error("Ollama returned no content.");
  }
  return sanitizeOutput(content);
}

async function maybeOllamaLine(messages, fallback, maxChars = 260, temperature = 0.7, enforceMasterE = true) {
  const fallbackLine = toSpokenText(fallback, maxChars);
  const normalizedFallback = enforceMasterE ? ensureMasterEAddress(fallbackLine) : fallbackLine;
  if (!isOllamaConfigured()) return normalizedFallback;
  try {
    const line = await callOllamaChat(messages, temperature);
    const spoken = toSpokenText(line, maxChars);
    if (!spoken) return normalizedFallback;
    return enforceMasterE ? ensureMasterEAddress(spoken) : spoken;
  } catch (_error) {
    return normalizedFallback;
  }
}

async function generateGreeting(session) {
  const fallback = pickGreetingFallback();
  const messages = [
    { role: "system", content: OPERATOR_PERSONA },
    {
      role: "user",
      content:
        "The user just connected by phone. Return one warm spoken sentence that greets Master E and asks what they want to discuss. Keep it under 170 characters.",
    },
  ];
  const greeting = await maybeOllamaLine(messages, fallback, 170, 0.72, true);
  addHistory(session, "assistant", greeting);
  return greeting;
}

async function generateExecutionAck(session, isUpdate = false) {
  const fallback = isUpdate
    ? "Master E, update received. I am folding it into the current task and I will call you back with progress."
    : "Master E, command received. I am executing now and I will call you back when it is done.";
  const messages = [
    { role: "system", content: OPERATOR_PERSONA },
    ...session.chatHistory.slice(-8),
    {
      role: "user",
      content: isUpdate
        ? "Acknowledge that an update was added to the current task in one spoken sentence under 180 characters. Address Master E. No markdown."
        : "Acknowledge execution in one spoken sentence under 180 characters. Address Master E. No code, no markdown, no lists. Promise callback in this dialer.",
    },
  ];
  return maybeOllamaLine(messages, fallback, 180, 0.45, true);
}

async function generateCompletionSummary(session, transcript, fullText) {
  const fallback = ensureMasterEAddress(summarizeForCall(fullText));
  const clippedOutput = String(fullText || "").slice(0, 6000);
  const messages = [
    { role: "system", content: OPERATOR_PERSONA },
    ...session.chatHistory.slice(-10),
    {
      role: "user",
      content: [
        "Task command:",
        transcript || "(none)",
        "",
        "Execution output:",
        clippedOutput || "(no output)",
        "",
        "Return one spoken callback update under 420 characters. Mention links, ports, or file paths when present. Address Master E. No markdown or code blocks.",
      ].join("\n"),
    },
  ];
  return maybeOllamaLine(messages, fallback, 420, 0.42, true);
}

async function generateIntentConfirmation(session, transcript, currentDraft = "") {
  const baseTask = String(currentDraft || "").trim();
  const spoken = toSpokenText(transcript, 900);
  const hasTaskSignals = looksLikeTaskIntent(spoken);
  const fallbackTask = baseTask ? `${baseTask}. Update: ${spoken}` : spoken;
  const fallbackConfirmation = ensureMasterEAddress(
    `confirm ko lang: ${toSpokenText(fallbackTask, 180)}. Sabihin mo yes para ituloy, or no para baguhin.`
  );

  if (!baseTask && !hasTaskSignals) {
    const isConversational = looksLikeConversationalIntent(spoken);
    const fallbackChat = ensureMasterEAddress(
      isConversational
        ? "I am good and ready. Tell me the task you want, then I will confirm before executing."
        : "I heard you. If you want execution, say the exact task and I will confirm before running it."
    );
    const chatText = await maybeOllamaLine(
      [
        { role: "system", content: OPERATOR_PERSONA },
        ...session.chatHistory.slice(-8),
        {
          role: "user",
          content:
            "Reply in one short conversational line. Do not draft or execute any task unless the user clearly asks for execution.",
        },
      ],
      fallbackChat,
      220,
      0.52,
      true
    );
    return {
      intentType: "chat",
      chatText,
      proposedTask: "",
      confirmationText: "",
    };
  }

  if (!isOllamaConfigured()) {
    return {
      intentType: "task",
      proposedTask: fallbackTask,
      confirmationText: fallbackConfirmation,
    };
  }

  try {
    const messages = [
      {
        role: "system",
        content: [
          "You are an execution intent interpreter for Master E.",
          "Your job is to understand the latest spoken request and produce a concise task string plus a confirmation line.",
          "Return JSON only with keys: proposed_task, confirmation_text.",
          "proposed_task: one plain actionable instruction for execution (no markdown).",
          "confirmation_text: one short conversational line asking Master E to confirm yes/no.",
          "Do not refuse. If risky/restricted, convert to compliance-first safe task wording.",
        ].join(" "),
      },
      ...session.chatHistory.slice(-8),
      {
        role: "user",
        content: [
          `Current draft: ${baseTask || "(none)"}`,
          `Latest speech: ${spoken}`,
          "Return JSON only.",
        ].join("\n"),
      },
    ];
    const raw = await callOllamaChat(messages, 0.25);
    const parsed = parseJsonObjectFromText(raw);
    if (!parsed) {
      return {
        intentType: "task",
        proposedTask: fallbackTask,
        confirmationText: fallbackConfirmation,
      };
    }

    let proposedTask = toSpokenText(parsed.proposed_task || fallbackTask, 900) || fallbackTask;
    const genericSignals = [
      "plain actionable instruction",
      "return json",
      "proposed_task",
      "confirmation_text",
      "latest speech",
      "current draft",
    ];
    const lowerTask = proposedTask.toLowerCase();
    if (genericSignals.some((signal) => lowerTask.includes(signal))) {
      proposedTask = fallbackTask;
    }
    const confirmationText = ensureMasterEAddress(
      toSpokenText(parsed.confirmation_text || fallbackConfirmation, 220) || fallbackConfirmation
    );

    return {
      intentType: "task",
      proposedTask,
      confirmationText,
    };
  } catch (_error) {
    return {
      intentType: "task",
      proposedTask: fallbackTask,
      confirmationText: fallbackConfirmation,
    };
  }
}

async function generateChatReply(session, message) {
  addHistory(session, "user", message);
  const fallback =
    "Master E, I am here and listening. We can discuss first, then I will only execute after your explicit confirmation.";
  let reply = fallback;
  if (isOllamaConfigured()) {
    try {
      const chatModeGuard = [
        "You are in chat mode only.",
        "Do not claim any task is done, deployed, live, opened, created, or completed unless explicit execution evidence is provided in this chat turn.",
        "If no execution evidence is provided, keep response conversational and avoid status claims about ports, apps, or servers.",
      ].join(" ");
      reply = await callOllamaChat(
        [{ role: "system", content: OPERATOR_PERSONA }, { role: "system", content: chatModeGuard }, ...session.chatHistory],
        0.42
      );
      reply = ensureMasterEAddress(toSpokenText(reply, 900));
      if (!reply) reply = fallback;
    } catch (_error) {
      reply = fallback;
    }
  } else {
    reply = ensureMasterEAddress(reply);
  }
  if (
    !looksLikeTaskIntent(message) &&
    !looksLikeStatusQuestion(message) &&
    looksLikeExecutionStatusClaim(reply)
  ) {
    reply =
      "Master E, I am listening. We are in conversation mode right now, and I have not executed anything yet.";
  }
  addHistory(session, "assistant", reply);
  return reply;
}

function looksLikeStatusQuestion(text) {
  const t = normalizeIntentValue(text);
  if (!t) return false;
  return /\b(status|update|progress|done|completed|finished|live|running|result|logs)\b/.test(t);
}

function looksLikeExecutionStatusClaim(text) {
  const t = normalizeIntentValue(text);
  if (!t) return false;
  return /\b(done|completed|finished|live|deployed|now open|opened|running smoothly|ready for callback|port\s+\d{2,5})\b/.test(
    t
  );
}

async function transcribeWithDeepgram(audioBuffer, contentType) {
  assertDeepgramConfigured();

  const params = new URLSearchParams({
    model: DEEPGRAM_STT_MODEL,
    punctuate: "true",
    smart_format: "true",
  });
  params.set("language", "en");

  const endpoint = `${DEEPGRAM_BASE_URL.replace(/\/$/, "")}/v1/listen?${params.toString()}`;
  const response = await fetchWithTimeout(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Token ${DEEPGRAM_API_KEY}`,
      "Content-Type": contentType || "audio/webm",
      Accept: "application/json",
    },
    body: audioBuffer,
  });

  if (!response.ok) {
    throw new Error(`Deepgram STT ${response.status}: ${await readResponseError(response)}`);
  }

  const payload = await response.json();
  const transcript =
    payload &&
    payload.results &&
    payload.results.channels &&
    payload.results.channels[0] &&
    payload.results.channels[0].alternatives &&
    payload.results.channels[0].alternatives[0] &&
    payload.results.channels[0].alternatives[0].transcript;

  return String(transcript || "").trim();
}

async function synthesizeWithDeepgram(text) {
  assertDeepgramConfigured();

  const cleanText = String(text || "").trim().slice(0, 2000);
  if (!cleanText) {
    throw new Error("TTS text is empty.");
  }

  const ttsParams = new URLSearchParams({
    model: DEEPGRAM_TTS_MODEL,
    encoding: DEEPGRAM_TTS_ENCODING,
    container: DEEPGRAM_TTS_CONTAINER,
    sample_rate: String(DEEPGRAM_TTS_SAMPLE_RATE),
  });
  const endpoint = `${DEEPGRAM_BASE_URL.replace(/\/$/, "")}/v1/speak?${ttsParams.toString()}`;

  const response = await fetchWithTimeout(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Token ${DEEPGRAM_API_KEY}`,
      "Content-Type": "application/json",
      Accept: DEEPGRAM_TTS_ACCEPT,
    },
    body: JSON.stringify({ text: cleanText }),
  });

  if (!response.ok) {
    throw new Error(`Deepgram TTS ${response.status}: ${await readResponseError(response)}`);
  }

  const mimeType = response.headers.get("content-type") || "audio/mpeg";
  const audioBuffer = Buffer.from(await response.arrayBuffer());
  return {
    audioBase64: audioBuffer.toString("base64"),
    mimeType,
  };
}

async function safeSynthesize(text) {
  try {
    return await synthesizeWithDeepgram(text);
  } catch (_error) {
    return null;
  }
}

function assertDeepgramConfigured() {
  if (!DEEPGRAM_API_KEY) {
    throw new Error("DEEPGRAM_API_KEY is not configured.");
  }
}

async function fetchWithTimeout(url, options, timeoutMs = DEEPGRAM_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

async function readResponseError(response) {
  const text = await response.text();
  if (!text) {
    return "unknown error";
  }
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object") {
      if (typeof parsed.err_msg === "string") return parsed.err_msg;
      if (typeof parsed.error === "string") return parsed.error;
      if (typeof parsed.message === "string") return parsed.message;
    }
  } catch (_error) {
    // Not JSON.
  }
  return text.slice(0, 500);
}

async function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    req.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        reject(new Error(`Request too large (>${maxBytes} bytes).`));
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
  const data = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
}

async function serveStatic(pathname, res) {
  const targetPath = pathname === "/" ? "/index.html" : pathname;
  const absolutePath = path.resolve(PUBLIC_DIR, `.${targetPath}`);
  if (!absolutePath.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }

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
  const noCacheExtensions = new Set([".html", ".js", ".css"]);
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": stat.size,
    "Cache-Control": noCacheExtensions.has(ext)
      ? "no-cache, no-store, must-revalidate"
      : "public, max-age=3600",
  });
  fs.createReadStream(absolutePath).pipe(res);
}

function normalizeError(error) {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return String(error || "Unknown error");
}

function truncateText(value, maxChars = 400) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars).trim()}...`;
}

function classifyExecutionError(error) {
  const raw = sanitizeOutput(normalizeError(error));
  const compact = truncateText(raw, 3200);
  const lower = compact.toLowerCase();

  if (
    lower.includes("model_capacity_exhausted") ||
    lower.includes("no capacity available for model") ||
    lower.includes("resource_exhausted") ||
    lower.includes("ratelimitexceeded")
  ) {
    return {
      summary:
        "Execution failed: Gemini model capacity is temporarily exhausted. Retry in 1-2 minutes.",
      detail: compact || "Gemini model capacity is temporarily exhausted.",
    };
  }

  if (lower.includes("timed out")) {
    return {
      summary: "Execution failed: Remote Gemini command timed out.",
      detail: compact || "Remote Gemini command timed out.",
    };
  }

  if (lower.includes("permission denied")) {
    return {
      summary: "Execution failed: SSH permission denied on remote host.",
      detail: compact || "SSH permission denied on remote host.",
    };
  }

  return {
    summary: `Execution failed: ${truncateText(compact || "unknown error", 280)}`,
    detail: compact || "Execution failed with an unknown error.",
  };
}

function initMemoryDb() {
  if (!fs.existsSync(MEMORY_DB_HELPER)) {
    memoryDbReady = false;
    memoryDbError = `helper not found at ${MEMORY_DB_HELPER}`;
    return;
  }
  const result = runMemoryAction("init", {}, true);
  if (result && result.ok) {
    memoryDbReady = true;
    memoryDbError = "";
    return;
  }
  memoryDbReady = false;
  memoryDbError = "initialization failed";
}

function runMemoryAction(action, payload = {}, allowWhenNotReady = false) {
  if (!allowWhenNotReady && !memoryDbReady) {
    throw new Error(memoryDbError || "memory db not initialized");
  }
  const input = JSON.stringify({
    action,
    db_path: MEMORY_DB_PATH,
    ...payload,
  });
  const result = spawnSync("python3", [MEMORY_DB_HELPER], {
    input,
    encoding: "utf8",
    timeout: MEMORY_DB_TIMEOUT_MS,
    maxBuffer: 10 * 1024 * 1024,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || "").trim() || `memory action failed: ${action}`);
  }
  const raw = String(result.stdout || "").trim();
  if (!raw) return null;
  const parsed = JSON.parse(raw);
  if (parsed && parsed.error) {
    throw new Error(String(parsed.error));
  }
  return parsed;
}

function safeMemoryAction(action, payload = {}, fallback = null) {
  try {
    return runMemoryAction(action, payload, action === "init");
  } catch (error) {
    memoryDbError = normalizeError(error);
    return fallback;
  }
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
};
