// Gemini Live (WebSocket) speech-to-speech client for browsers.
// Streams 16kHz PCM from the mic and plays 24kHz PCM output.

const DEFAULTS = {
  model: "models/gemini-2.5-flash-native-audio-preview-12-2025",
  voice: "Kore",
  inputMimeType: "audio/pcm;rate=16000",
  outputSampleRate: 24000,
};

const LS_KEYS = {
  apiKey: "gemini_live_api_key",
  model: "gemini_live_model",
  voice: "gemini_live_voice",
  systemPrompt: "gemini_live_system_prompt",
};

function $(id) {
  return document.getElementById(id);
}

function nowTime() {
  return new Date().toLocaleTimeString([], { hour12: false });
}

function clamp(min, v, max) {
  return Math.min(max, Math.max(min, v));
}

function base64ToBytes(b64) {
  const bin = atob(String(b64 || "").replace(/\s+/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes) {
  // Avoid stack overflow on large arrays by chunking.
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function downsampleToMonoFloat32(input, inRate, outRate) {
  if (inRate === outRate) return input;
  if (outRate > inRate) return input; // Unexpected; best-effort passthrough.

  const ratio = inRate / outRate;
  const newLength = Math.round(input.length / ratio);
  const result = new Float32Array(newLength);

  let offsetResult = 0;
  let offsetInput = 0;
  while (offsetResult < result.length) {
    const nextOffsetInput = Math.round((offsetResult + 1) * ratio);
    let sum = 0;
    let count = 0;
    for (let i = offsetInput; i < nextOffsetInput && i < input.length; i += 1) {
      sum += input[i];
      count += 1;
    }
    result[offsetResult] = count ? sum / count : 0;
    offsetResult += 1;
    offsetInput = nextOffsetInput;
  }

  return result;
}

function float32ToPcm16Bytes(float32) {
  const out = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i += 1) {
    const s = clamp(-1, float32[i], 1);
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return new Uint8Array(out.buffer);
}

function pcm16BytesToFloat32(pcmBytes) {
  // Little-endian 16-bit.
  const buf = pcmBytes.buffer.slice(
    pcmBytes.byteOffset,
    pcmBytes.byteOffset + pcmBytes.byteLength,
  );
  const int16 = new Int16Array(buf);
  const out = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i += 1) out[i] = int16[i] / 32768;
  return out;
}

class GeminiLiveApp {
  constructor() {
    this.ws = null;
    this.isSetupComplete = false;

    this.micStream = null;
    this.audioCtx = null;
    this.micSource = null;
    this.processor = null;
    this.zeroGain = null;
    this.inputSampleRate = 48000;

    this.playoutTime = 0;
    this.playingSources = new Set();

    this.isPttDown = false;
    this.lastInputText = "";
    this.lastOutputText = "";

    this.ui = {
      apiKey: $("api-key"),
      model: $("model"),
      voice: $("voice"),
      systemPrompt: $("system-prompt"),
      connectBtn: $("connect-btn"),
      disconnectBtn: $("disconnect-btn"),
      statusPill: $("status-pill"),
      ptt: $("ptt"),
      pttIcon: $("ptt-icon"),
      pttHint: $("ptt-hint"),
      pttSubhint: $("ptt-subhint"),
      inputTranscript: $("input-transcript"),
      outputTranscript: $("output-transcript"),
      log: $("log"),
      clearLog: $("clear-log"),
    };

    this.init();
  }

  init() {
    this.ui.apiKey.value =
      localStorage.getItem(LS_KEYS.apiKey) || "";
    this.ui.model.value =
      localStorage.getItem(LS_KEYS.model) || DEFAULTS.model;
    this.ui.voice.value =
      localStorage.getItem(LS_KEYS.voice) || DEFAULTS.voice;
    this.ui.systemPrompt.value =
      localStorage.getItem(LS_KEYS.systemPrompt) ||
      "You are a concise, helpful voice assistant. Ask one clarifying question when needed.";

    this.ui.connectBtn.addEventListener("click", () => this.connect());
    this.ui.disconnectBtn.addEventListener("click", () => this.disconnect());
    this.ui.clearLog.addEventListener("click", () => this.clearLog());

    this.bindPtt(this.ui.ptt);

    // iOS: unlock audio on any tap.
    document.addEventListener(
      "pointerdown",
      () => {
        if (this.audioCtx?.state === "suspended") this.audioCtx.resume().catch(() => {});
      },
      { passive: true },
    );

    this.setStatus("Disconnected", "idle");
    this.logEvent("Ready. Press Connect to start a Live session.", "info");
  }

  bindPtt(btn) {
    const start = async (e) => {
      e.preventDefault();
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.isSetupComplete) {
        this.logEvent("Not connected (or setup not complete).", "warn");
        return;
      }

      if (this.isPttDown) return;
      this.isPttDown = true;
      try {
        await this.ensureMic();
        await this.ensureAudioContext();
        this.startCaptureGraphIfNeeded();
        this.stopAllPlayback(); // barge-in UX
        this.sendJson({ realtimeInput: { activityStart: {} } });
        this.updatePttUI(true);
      } catch (err) {
        this.isPttDown = false;
        this.updatePttUI(false);
        this.logEvent(`Mic error: ${err?.message || err}`, "error");
      }
    };

    const end = (e) => {
      e.preventDefault();
      if (!this.isPttDown) return;
      this.isPttDown = false;
      this.sendJson({ realtimeInput: { activityEnd: {} } });
      this.updatePttUI(false);
    };

    btn.addEventListener("pointerdown", start);
    btn.addEventListener("pointerup", end);
    btn.addEventListener("pointerleave", end);
    btn.addEventListener("pointercancel", end);
    btn.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  updatePttUI(active) {
    this.ui.ptt.classList.toggle("bg-slate-900", !active);
    this.ui.ptt.classList.toggle("bg-emerald-600", active);
    this.ui.ptt.classList.toggle("shadow-emerald-400/30", active);
    this.ui.pttHint.textContent = active ? "Listening..." : "Press and hold to talk. Release to send.";
    this.ui.pttSubhint.textContent = active
      ? "Release to end your turn."
      : "Tip: If audio won’t play, tap once to unlock audio output.";
    this.ui.pttIcon.className = `fa-solid ${active ? "fa-circle" : "fa-microphone"} text-xl`;
  }

  setStatus(text, kind) {
    this.ui.statusPill.textContent = text;
    this.ui.statusPill.className =
      "px-2.5 py-1 rounded-full text-[11px] font-black uppercase tracking-wider " +
      (kind === "ok"
        ? "bg-emerald-100 text-emerald-700"
        : kind === "warn"
          ? "bg-amber-100 text-amber-800"
          : kind === "error"
            ? "bg-rose-100 text-rose-700"
            : "bg-slate-100 text-slate-600");
  }

  logEvent(message, level = "info") {
    const el = document.createElement("div");
    el.className =
      "text-[12px] leading-snug rounded-xl px-3 py-2 border " +
      (level === "error"
        ? "bg-rose-50 border-rose-200 text-rose-700"
        : level === "warn"
          ? "bg-amber-50 border-amber-200 text-amber-800"
          : "bg-slate-50 border-slate-200 text-slate-700");
    el.innerHTML = `<span class="mono text-[11px] text-slate-500">${nowTime()}</span> <span>${this.escapeHtml(
      String(message || ""),
    )}</span>`;
    this.ui.log.appendChild(el);
    this.ui.log.scrollTop = this.ui.log.scrollHeight;
  }

  clearLog() {
    this.ui.log.innerHTML = "";
    this.logEvent("Log cleared.", "info");
  }

  escapeHtml(str) {
    return str
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  saveInputs() {
    localStorage.setItem(LS_KEYS.apiKey, this.ui.apiKey.value.trim());
    localStorage.setItem(LS_KEYS.model, this.ui.model.value.trim());
    localStorage.setItem(LS_KEYS.voice, this.ui.voice.value.trim());
    localStorage.setItem(LS_KEYS.systemPrompt, this.ui.systemPrompt.value);
  }

  liveWsUrl(apiKey) {
    const base =
      "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
    // Browser WebSocket can’t set headers; use ?key=... (Gemini Developer API style).
    return `${base}?key=${encodeURIComponent(apiKey)}`;
  }

  serverWsUrl() {
    // Same-origin by default; fallback for file:// testing.
    const proto = globalThis.location.protocol === "https:" ? "wss" : "ws";
    if (globalThis.location.host) {
      return `${proto}://${globalThis.location.host}/ws/gemini-live`;
    }
    return "ws://localhost:8000/ws/gemini-live";
  }

  connect() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;

    this.saveInputs();
    const apiKey = this.ui.apiKey.value.trim();
    const url = apiKey ? this.liveWsUrl(apiKey) : this.serverWsUrl();
    this.logEvent(
      apiKey ? "Connecting directly to Gemini..." : "Connecting to server proxy...",
      "info",
    );
    this.setStatus("Connecting", "warn");

    this.isSetupComplete = false;
    this.ws = new WebSocket(url);
    this.ws.binaryType = "arraybuffer";

    this.ws.addEventListener("open", async () => {
      this.setStatus("Connected", "warn");
      this.ui.connectBtn.classList.add("hidden");
      this.ui.disconnectBtn.classList.remove("hidden");

      try {
        await this.ensureAudioContext();
      } catch (err) {
        this.logEvent(`Audio init failed: ${err?.message || err}`, "warn");
      }

      this.sendSetup();
    });

    this.ws.addEventListener("message", (evt) => {
      void this.handleServerMessage(evt.data);
    });

    this.ws.addEventListener("error", () => {
      this.logEvent("WebSocket error.", "error");
      this.setStatus("Error", "error");
    });

    this.ws.addEventListener("close", (evt) => {
      this.isSetupComplete = false;
      this.logEvent(`Disconnected (code ${evt.code}).`, "warn");
      this.setStatus("Disconnected", "idle");
      this.ui.connectBtn.classList.remove("hidden");
      this.ui.disconnectBtn.classList.add("hidden");
      this.cleanupMedia();
    });
  }

  disconnect() {
    if (this.ws) {
      try {
        this.ws.close(1000, "Client disconnect");
      } catch {
        // ignore
      }
    }
    this.ws = null;
    this.isSetupComplete = false;
    this.setStatus("Disconnected", "idle");
    this.ui.connectBtn.classList.remove("hidden");
    this.ui.disconnectBtn.classList.add("hidden");
    this.cleanupMedia();
  }

  sendSetup() {
    let model = this.ui.model.value.trim() || DEFAULTS.model;
    if (model && !model.startsWith("models/")) model = `models/${model}`;
    const voice = this.ui.voice.value.trim() || DEFAULTS.voice;
    const systemPrompt = this.ui.systemPrompt.value.trim();

    // Disable automatic activity detection so we can explicitly mark turns with activityStart/activityEnd.
    const payload = {
      setup: {
        model,
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: voice },
            },
          },
        },
        realtimeInputConfig: {
          automaticActivityDetection: { disabled: true },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        ...(systemPrompt
          ? {
              systemInstruction: {
                role: "system",
                parts: [{ text: systemPrompt }],
              },
            }
          : {}),
      },
    };

    this.sendJson(payload);
    this.logEvent(`Sent setup (model=${model}, voice=${voice}).`, "info");
  }

  sendJson(obj) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      const s = JSON.stringify(obj);
      // Basic backpressure guard.
      if (this.ws.bufferedAmount > 2_000_000) return;
      this.ws.send(s);
    } catch (err) {
      this.logEvent(`Send failed: ${err?.message || err}`, "error");
    }
  }

  async handleServerMessage(raw) {
    let text = "";
    try {
      if (typeof raw === "string") text = raw;
      else if (raw instanceof ArrayBuffer) text = new TextDecoder().decode(raw);
      else if (raw && typeof raw.text === "function") text = await raw.text();
      else text = String(raw || "");
    } catch {
      text = String(raw || "");
    }

    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      this.logEvent("Received non-JSON message.", "warn");
      return;
    }

    if (msg.setupComplete) {
      this.isSetupComplete = true;
      this.setStatus("Ready", "ok");
      this.logEvent("Setup complete. Hold mic to talk.", "info");
      return;
    }

    if (msg.serverContent) {
      const sc = msg.serverContent;

      if (sc.interrupted) {
        this.stopAllPlayback();
        this.logEvent("Server interrupted output.", "warn");
      }

      if (sc.inputTranscription?.text) {
        this.lastInputText = sc.inputTranscription.text;
        this.ui.inputTranscript.textContent = this.lastInputText;
      }

      if (sc.outputTranscription?.text) {
        this.lastOutputText = sc.outputTranscription.text;
        this.ui.outputTranscript.textContent = this.lastOutputText;
      }

      const parts = sc.modelTurn?.parts || [];
      for (const part of parts) {
        const b64 = part?.inlineData?.data;
        if (b64) this.enqueueOutputAudio(b64);
      }

      if (sc.turnComplete) {
        if (this.lastInputText) this.logEvent(`You: ${this.lastInputText}`, "info");
        if (this.lastOutputText) this.logEvent(`Model: ${this.lastOutputText}`, "info");
      }
    }
  }

  async ensureMic() {
    if (this.micStream) return;
    const constraints = {
      audio: {
        echoCancellation: { ideal: true },
        noiseSuppression: { ideal: true },
        autoGainControl: { ideal: true },
        channelCount: { ideal: 1 },
        sampleRate: { ideal: 16000 },
        sampleSize: { ideal: 16 },
      },
    };
    this.micStream = await navigator.mediaDevices.getUserMedia(constraints);
    this.logEvent("Microphone ready.", "info");
  }

  async ensureAudioContext() {
    if (this.audioCtx) {
      if (this.audioCtx.state === "suspended") await this.audioCtx.resume();
      return;
    }

    // Use the device default rate. We'll downsample for input and rely on WebAudio resampling for output.
    this.audioCtx = new (globalThis.AudioContext || globalThis.webkitAudioContext)();
    this.inputSampleRate = this.audioCtx.sampleRate || 48000;

    this.zeroGain = this.audioCtx.createGain();
    this.zeroGain.gain.value = 0;
    this.zeroGain.connect(this.audioCtx.destination);
  }

  startCaptureGraphIfNeeded() {
    if (!this.audioCtx || !this.micStream) return;
    if (this.processor) return;

    this.micSource = this.audioCtx.createMediaStreamSource(this.micStream);
    // Buffer size 2048 keeps latency reasonable while not spamming base64 too hard.
    this.processor = this.audioCtx.createScriptProcessor(2048, 1, 1);

    this.processor.onaudioprocess = (evt) => {
      // Always silence output (avoid feedback).
      const out = evt.outputBuffer.getChannelData(0);
      out.fill(0);

      if (!this.isPttDown) return;
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      if (!this.isSetupComplete) return;

      const input = evt.inputBuffer.getChannelData(0);
      const mono = downsampleToMonoFloat32(input, this.inputSampleRate, 16000);
      const pcmBytes = float32ToPcm16Bytes(mono);
      const b64 = bytesToBase64(pcmBytes);
      this.sendJson({
        realtimeInput: {
          audio: {
            mimeType: DEFAULTS.inputMimeType,
            data: b64,
          },
        },
      });
    };

    this.micSource.connect(this.processor);
    this.processor.connect(this.zeroGain);
  }

  enqueueOutputAudio(b64) {
    if (!this.audioCtx) return;
    this.startCaptureGraphIfNeeded();

    const bytes = base64ToBytes(b64);
    const float32 = pcm16BytesToFloat32(bytes);

    const buffer = this.audioCtx.createBuffer(
      1,
      float32.length,
      DEFAULTS.outputSampleRate,
    );
    buffer.getChannelData(0).set(float32);

    const source = this.audioCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.audioCtx.destination);

    const t0 = this.audioCtx.currentTime;
    const startAt = Math.max(t0 + 0.02, this.playoutTime || t0 + 0.02);
    source.start(startAt);
    this.playoutTime = startAt + buffer.duration;

    this.playingSources.add(source);
    source.onended = () => {
      this.playingSources.delete(source);
      if (this.playingSources.size === 0) {
        // prevent drift
        this.playoutTime = Math.max(this.playoutTime, this.audioCtx.currentTime);
      }
    };
  }

  stopAllPlayback() {
    for (const s of this.playingSources) {
      try {
        s.stop();
      } catch {
        // ignore
      }
    }
    this.playingSources.clear();
    if (this.audioCtx) this.playoutTime = this.audioCtx.currentTime;
  }

  cleanupMedia() {
    this.isPttDown = false;
    this.updatePttUI(false);
    this.stopAllPlayback();

    if (this.processor) {
      try {
        this.processor.disconnect();
      } catch {
        // ignore
      }
      this.processor.onaudioprocess = null;
      this.processor = null;
    }
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // ignore
      }
      this.micSource = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    // Keep AudioContext around so we don’t fight autoplay; it’ll be resumed by gesture.
  }
}

// eslint-disable-next-line no-new
new GeminiLiveApp();
