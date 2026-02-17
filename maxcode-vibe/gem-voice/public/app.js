"use strict";

const DIAL_PLACEHOLDER = "+___ __ ___ ____";
const MAX_DIAL_DIGITS = 15;
const RINGTONE_SRC = "/assets/ringtone.mp3";
const MAX_RENDERED_MESSAGES = 180;
const MAX_MESSAGE_CHARS = 2200;
const AUTO_VOICE_THRESHOLD = 0.024;
const AUTO_VOICE_SILENCE_MS = 900;
const AUTO_VOICE_MIN_MS = 500;
const AUTO_VOICE_MAX_MS = 12000;
const AUTO_VOICE_RESTART_MS = 450;

const state = {
  dialed: "",
  sessionId: null,
  eventSource: null,
  pendingIncoming: null,
  stream: null,
  recorder: null,
  chunks: [],
  activeTab: "dial",
  messageMode: "chat",
  ringVibrateInterval: null,
  ringAudio: null,
  ringFallbackInterval: null,
  ringFallbackContext: null,
  voiceContext: null,
  composeStream: null,
  composeRecorder: null,
  composeChunks: [],
  micWarningShown: false,
  activeJobId: null,
  taskLogsOpen: false,
  taskLogs: [],
  unseenTaskLogs: 0,
  autoTalkEnabled: false,
  autoTalkBusy: false,
  autoTalkRafId: 0,
  autoTalkRecorder: null,
  autoTalkChunks: [],
  autoTalkAnalyser: null,
  autoTalkSource: null,
  autoTalkData: null,
  autoTalkSpeechDetected: false,
  autoTalkStartedAt: 0,
  autoTalkLastVoiceAt: 0,
  autoTalkResumeTimer: null,
  autoTalkResumeAfterIncoming: false,
  pendingApprovalTask: "",
};

const elements = {
  historyView: document.getElementById("historyView"),
  dialView: document.getElementById("dialView"),
  messagesView: document.getElementById("messagesView"),
  dialDisplay: document.getElementById("dialDisplay"),
  addNumberBtn: document.getElementById("addNumberBtn"),
  keypad: document.getElementById("keypad"),
  callBtn: document.getElementById("callBtn"),
  backspaceBtn: document.getElementById("backspaceBtn"),
  runtimeControls: document.getElementById("runtimeControls"),
  talkBtn: document.getElementById("talkBtn"),
  talkBtnLabel: document.getElementById("talkBtnLabel"),
  recordClipBtn: document.getElementById("recordClipBtn"),
  micFallbackInput: document.getElementById("micFallbackInput"),
  hangupBtn: document.getElementById("hangupBtn"),
  operatorStatus: document.getElementById("operatorStatus"),
  latestUpdate: document.getElementById("latestUpdate"),
  messageLog: document.getElementById("messageLog"),
  messageForm: document.getElementById("messageForm"),
  messageInput: document.getElementById("messageInput"),
  sendMessageBtn: document.getElementById("sendMessageBtn"),
  voiceInputBtn: document.getElementById("voiceInputBtn"),
  taskLogsBtn: document.getElementById("taskLogsBtn"),
  taskLogsLink: document.getElementById("taskLogsLink"),
  taskLogsPanel: document.getElementById("taskLogsPanel"),
  taskLogsList: document.getElementById("taskLogsList"),
  taskLogsBadge: document.getElementById("taskLogsBadge"),
  taskLogsRefreshBtn: document.getElementById("taskLogsRefreshBtn"),
  modeChatBtn: document.getElementById("modeChatBtn"),
  modeExecuteBtn: document.getElementById("modeExecuteBtn"),
  tabRecentsBtn: document.getElementById("tabRecentsBtn"),
  tabDialBtn: document.getElementById("tabDialBtn"),
  tabMessagesBtn: document.getElementById("tabMessagesBtn"),
  incoming: document.getElementById("incoming"),
  incomingSummary: document.getElementById("incomingSummary"),
  answerBtn: document.getElementById("answerBtn"),
  declineBtn: document.getElementById("declineBtn"),
};

init();

function init() {
  applyDeviceProfile();
  window.addEventListener("resize", applyDeviceProfile, { passive: true });
  window.addEventListener("orientationchange", applyDeviceProfile, { passive: true });

  elements.keypad.addEventListener("click", onKeypadClick);
  elements.backspaceBtn.addEventListener("click", removeLastDigit);
  elements.callBtn.addEventListener("click", startCall);
  elements.hangupBtn.addEventListener("click", endCall);
  elements.addNumberBtn.addEventListener("click", () => {
    appendMessage("system", "Contact saving is not enabled yet. Use the dial code to connect.");
  });

  elements.talkBtn.addEventListener("click", toggleAutoTalk);
  elements.recordClipBtn.addEventListener("click", openMicFallbackCapture);
  elements.micFallbackInput.addEventListener("change", onMicFallbackCapture);

  elements.tabDialBtn.addEventListener("click", () => setTab("dial"));
  if (elements.tabRecentsBtn) {
    elements.tabRecentsBtn.addEventListener("click", () => setTab("history"));
  }
  elements.tabMessagesBtn.addEventListener("click", () => setTab("messages"));

  elements.modeChatBtn.addEventListener("click", () => setMessageMode("chat"));
  elements.modeExecuteBtn.addEventListener("click", () => setMessageMode("execute"));
  elements.taskLogsBtn.addEventListener("click", toggleTaskLogsPanel);
  if (elements.taskLogsLink) {
    elements.taskLogsLink.addEventListener("click", () => {
      if (!state.sessionId) {
        return;
      }
      updateTaskLogsLink();
    });
  }
  elements.taskLogsRefreshBtn.addEventListener("click", refreshTaskLogs);
  elements.voiceInputBtn.addEventListener("click", toggleVoiceInputRecording);

  elements.messageForm.addEventListener("submit", submitMessage);

  elements.answerBtn.addEventListener("click", answerIncoming);
  elements.declineBtn.addEventListener("click", dismissIncoming);

  renderDial();
  setOperatorStatus("Dial 54321 then call.");
  setLatestUpdate("Operator idle.");
  setMessageMode("chat");
  setTab("dial");
  syncMicControls();
  updateAutoTalkUi();
  updateTaskLogsBadge();
  updateTaskLogsLink();
}

function applyDeviceProfile() {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
  const touchPoints = typeof navigator !== "undefined" ? navigator.maxTouchPoints || 0 : 0;
  const hasTouch = touchPoints > 0 || (typeof window !== "undefined" && "ontouchstart" in window);
  const coarsePointer =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(hover: none) and (pointer: coarse)").matches;
  const phoneUa = /(android|iphone|ipod|mobile|windows phone|blackberry|opera mini|webos)/i.test(ua);
  const compactViewport =
    typeof window !== "undefined" &&
    Math.min(window.innerWidth || 0, window.innerHeight || 0) <= 1024;
  const nativeMobile = phoneUa || (coarsePointer && hasTouch && compactViewport);
  document.body.classList.toggle("device-mobile", nativeMobile);
}

function onKeypadClick(event) {
  const button = event.target.closest("[data-value]");
  if (!button) return;
  if (state.dialed.length >= MAX_DIAL_DIGITS) return;
  state.dialed += String(button.dataset.value || "");
  renderDial();
}

function removeLastDigit() {
  if (!state.dialed) return;
  state.dialed = state.dialed.slice(0, -1);
  renderDial();
}

function renderDial() {
  if (!state.dialed) {
    elements.dialDisplay.textContent = DIAL_PLACEHOLDER;
    if (elements.backspaceBtn) elements.backspaceBtn.style.display = "none";
    return;
  }
  elements.dialDisplay.textContent = formatDial(state.dialed);
  if (elements.backspaceBtn) elements.backspaceBtn.style.display = "inline-flex";
}

function formatDial(value) {
  if (!value) return DIAL_PLACEHOLDER;
  if (value.length <= 5) {
    return value.split("").join(" ");
  }
  return value.replace(/(.{3})/g, "$1 ").trim();
}

function setTab(tab) {
  state.activeTab = tab;
  const isDial = tab === "dial";
  const isMessages = tab === "messages";
  const isHistory = tab === "history";

  if (elements.historyView) {
    elements.historyView.classList.toggle("hidden", !isHistory);
  }
  elements.dialView.classList.toggle("hidden", !isDial);
  elements.messagesView.classList.toggle("hidden", !isMessages);

  if (elements.tabRecentsBtn) {
    elements.tabRecentsBtn.classList.toggle("is-active", isHistory);
  }
  elements.tabDialBtn.classList.toggle("is-active", isDial);
  elements.tabMessagesBtn.classList.toggle("is-active", isMessages);

  if (isMessages && state.taskLogsOpen) {
    state.unseenTaskLogs = 0;
    updateTaskLogsBadge();
  }
}

function setMessageMode(mode) {
  state.messageMode = mode;
  const isChat = mode === "chat";
  elements.modeChatBtn.classList.toggle("is-active", isChat);
  elements.modeExecuteBtn.classList.toggle("is-active", !isChat);
  if (isChat) {
    state.pendingApprovalTask = "";
  }
  elements.messageInput.placeholder = isChat
    ? "Ask the operator anything..."
    : "Describe the task to execute...";
}

function toggleTaskLogsPanel() {
  setTaskLogsOpen(!state.taskLogsOpen);
  if (state.taskLogsOpen) {
    refreshTaskLogs();
  }
}

function setTaskLogsOpen(open) {
  state.taskLogsOpen = Boolean(open);
  elements.taskLogsPanel.classList.toggle("hidden", !state.taskLogsOpen);
  if (state.taskLogsOpen) {
    state.unseenTaskLogs = 0;
    updateTaskLogsBadge();
  }
}

function updateTaskLogsBadge() {
  const count = state.unseenTaskLogs;
  if (count > 0) {
    elements.taskLogsBadge.classList.remove("hidden");
    elements.taskLogsBadge.textContent = count > 99 ? "99+" : String(count);
  } else {
    elements.taskLogsBadge.classList.add("hidden");
    elements.taskLogsBadge.textContent = "0";
  }
}

function addTaskLog(payload) {
  const line = String(payload.line || "").trim();
  if (!line) return;
  const entry = {
    jobId: String(payload.jobId || state.activeJobId || "unknown"),
    stream: payload.stream === "stderr" ? "stderr" : "stdout",
    line,
    at: String(payload.at || new Date().toISOString()),
  };
  state.taskLogs.push(entry);
  if (state.taskLogs.length > 1200) {
    state.taskLogs = state.taskLogs.slice(-1200);
  }
  if (!state.taskLogsOpen || state.activeTab !== "messages") {
    state.unseenTaskLogs += 1;
    updateTaskLogsBadge();
  }
  renderTaskLogs();
}

function renderTaskLogs() {
  elements.taskLogsList.innerHTML = "";
  const fragment = document.createDocumentFragment();
  const logs = state.taskLogs.slice(-240);
  for (const item of logs) {
    const row = document.createElement("article");
    row.className = `task-log-line ${item.stream}`;

    const meta = document.createElement("span");
    meta.className = "task-log-meta";
    meta.textContent = `${formatClock(item.at)}  ${item.stream.toUpperCase()}  ${item.jobId}`;

    const content = document.createElement("span");
    content.textContent = item.line;

    row.appendChild(meta);
    row.appendChild(content);
    fragment.appendChild(row);
  }
  elements.taskLogsList.appendChild(fragment);
  elements.taskLogsList.scrollTop = elements.taskLogsList.scrollHeight;
}

function formatClock(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "--:--:--";
  return date.toLocaleTimeString([], { hour12: false });
}

async function refreshTaskLogs() {
  if (!state.sessionId) return;
  try {
    const query = state.activeJobId ? `?jobId=${encodeURIComponent(state.activeJobId)}&limit=500` : "?limit=500";
    const response = await fetch(`/api/tasks/${state.sessionId}/logs${query}`);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Unable to load task logs.");
    state.taskLogs = Array.isArray(payload.logs) ? payload.logs.map((item) => ({
      jobId: String(item.job_id || item.jobId || "unknown"),
      stream: item.stream === "stderr" ? "stderr" : "stdout",
      line: String(item.line || ""),
      at: String(item.created_at || item.at || new Date().toISOString()),
    })) : [];
    if (payload.activeJobId) {
      state.activeJobId = String(payload.activeJobId);
    }
    updateTaskLogsLink();
    state.unseenTaskLogs = 0;
    updateTaskLogsBadge();
    renderTaskLogs();
  } catch (error) {
    appendMessage("system", normalizeError(error));
  }
}

async function startCall() {
  if (state.sessionId) {
    appendMessage("system", "Already connected.");
    setTab("messages");
    return;
  }

  setOperatorStatus("Calling operator...");
  setLatestUpdate("Establishing secure line.");
  startRingtone();

  try {
    const response = await fetch("/api/call/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dialCode: state.dialed }),
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Unable to start call.");
    }

    stopRingtone();
    state.sessionId = payload.sessionId;
    state.activeJobId = null;
    state.taskLogs = [];
    state.unseenTaskLogs = 0;
    setTaskLogsOpen(false);
    renderTaskLogs();
    updateTaskLogsBadge();
    updateTaskLogsLink();
    elements.runtimeControls.classList.remove("hidden");
    syncMicControls();
    updateAutoTalkUi();
    setOperatorStatus("Connected");
    setLatestUpdate(payload.greetingText || "Connected.");
    appendMessage("assistant", payload.greetingText || "Connected.");
    openEventStream();
    setTab("messages");
    setMessageMode("chat");

    if (payload.greetingAudioBase64) {
      await playServerAudio(payload.greetingAudioBase64, payload.greetingAudioMimeType);
    }
    await startAutoTalk();
  } catch (error) {
    stopRingtone();
    setOperatorStatus("Call failed");
    setLatestUpdate(normalizeError(error));
    appendMessage("system", normalizeError(error));
  }
}

async function endCall() {
  if (!state.sessionId) return;
  try {
    await fetch("/api/call/end", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: state.sessionId }),
    });
  } catch (_error) {
    // Ignore call end request errors.
  }
  teardownSession("Call ended.");
}

function teardownSession(note) {
  stopAutoTalk(false);
  stopRecorderStream();
  stopComposeRecorderStream();
  stopRingtone();
  closeEventStream();
  state.sessionId = null;
  state.pendingIncoming = null;
  state.micWarningShown = false;
  state.activeJobId = null;
  state.taskLogs = [];
  state.unseenTaskLogs = 0;
  state.autoTalkResumeAfterIncoming = false;
  state.pendingApprovalTask = "";
  setTaskLogsOpen(false);
  renderTaskLogs();
  updateTaskLogsBadge();
  updateTaskLogsLink();
  elements.runtimeControls.classList.add("hidden");
  elements.incoming.classList.add("hidden");
  setOperatorStatus("Disconnected");
  setLatestUpdate("Operator idle.");
  updateAutoTalkUi();
  if (note) appendMessage("system", note);
}

function openEventStream() {
  if (!state.sessionId) return;
  closeEventStream();

  state.eventSource = new EventSource(`/api/events/${state.sessionId}`);
  state.eventSource.onmessage = (event) => {
    if (!event.data) return;
    try {
      const payload = JSON.parse(event.data);
      handleEvent(payload);
    } catch (_error) {
      // Ignore malformed event payload.
    }
  };
  state.eventSource.onerror = () => {
    setOperatorStatus("Connection unstable");
  };
}

function closeEventStream() {
  if (!state.eventSource) return;
  state.eventSource.close();
  state.eventSource = null;
}

function handleEvent(payload) {
  if (!payload || !payload.type) return;

  if (payload.type === "job_queued") {
    setOperatorStatus("Task queued");
    setLatestUpdate("Execution queue updated.");
    appendMessage("system", "Task queued.");
    return;
  }

  if (payload.type === "job_started") {
    state.activeJobId = payload.jobId || state.activeJobId;
    updateTaskLogsLink();
    setOperatorStatus("Executing");
    setLatestUpdate("Running command on server.");
    appendMessage("assistant", "I am running that now.");
    return;
  }

  if (payload.type === "task_log") {
    addTaskLog(payload);
    setLatestUpdate(payload.line || "Task output updated.");
    return;
  }

  if (payload.type === "incoming_call") {
    if (payload.jobId && payload.jobId === state.activeJobId) {
      state.activeJobId = null;
      updateTaskLogsLink();
    }
    state.autoTalkResumeAfterIncoming = state.autoTalkEnabled;
    stopAutoTalk(false);
    state.pendingIncoming = payload;
    elements.incomingSummary.textContent = payload.summaryText || "Task completed.";
    elements.incoming.classList.remove("hidden");
    startRingtone();
    setOperatorStatus("Incoming callback");
    setLatestUpdate("Tap Answer for completion report.");
    return;
  }

  if (payload.type === "session_closed") {
    teardownSession("Session closed.");
  }
}

function updateTaskLogsLink() {
  if (!elements.taskLogsLink) return;
  if (!state.sessionId) {
    elements.taskLogsLink.classList.add("hidden");
    elements.taskLogsLink.setAttribute("href", "#");
    return;
  }
  const query = state.activeJobId
    ? `?jobId=${encodeURIComponent(state.activeJobId)}&limit=500`
    : "?limit=500";
  elements.taskLogsLink.setAttribute("href", `/api/tasks/${state.sessionId}/logs${query}`);
  elements.taskLogsLink.classList.remove("hidden");
}

function updateAutoTalkUi() {
  const active = state.autoTalkEnabled;
  elements.talkBtn.classList.toggle("auto-active", active);
  elements.talkBtn.classList.toggle("recording", active && !!state.autoTalkRecorder);
  elements.talkBtn.setAttribute("aria-pressed", active ? "true" : "false");
  if (elements.talkBtnLabel) {
    elements.talkBtnLabel.textContent = active ? "Auto Talk ON" : "Auto Talk";
  }
}

async function toggleAutoTalk(event) {
  event.preventDefault();
  if (!state.sessionId) {
    appendMessage("system", "Start a call before voice commands.");
    return;
  }
  if (state.autoTalkEnabled) {
    stopAutoTalk(true);
    return;
  }
  await startAutoTalk();
}

async function startAutoTalk() {
  if (!state.sessionId) return;
  const micCheck = getLiveMicSupportStatus();
  if (!micCheck.ok) {
    setOperatorStatus("Microphone blocked");
    setLatestUpdate(micCheck.reason);
    appendMessage("system", micCheck.reason);
    syncMicControls();
    return;
  }
  if (!window.MediaRecorder) {
    appendMessage("system", "MediaRecorder is not supported on this browser.");
    return;
  }

  try {
    if (!state.stream) {
      const mediaDevices =
        typeof navigator !== "undefined" && navigator && navigator.mediaDevices
          ? navigator.mediaDevices
          : null;
      const getUserMedia = mediaDevices && typeof mediaDevices.getUserMedia === "function"
        ? mediaDevices.getUserMedia.bind(mediaDevices)
        : null;
      if (!getUserMedia) {
        throw new Error("Live microphone capture is not supported here. Use Record Clip.");
      }
      state.stream = await getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    }

    if (!state.autoTalkAnalyser) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        const context = getVoiceContext();
        if (context.state === "suspended") {
          await context.resume();
        }
        state.autoTalkSource = context.createMediaStreamSource(state.stream);
        state.autoTalkAnalyser = context.createAnalyser();
        state.autoTalkAnalyser.fftSize = 2048;
        state.autoTalkData = new Uint8Array(state.autoTalkAnalyser.fftSize);
        state.autoTalkSource.connect(state.autoTalkAnalyser);
      }
    }

    state.autoTalkEnabled = true;
    updateAutoTalkUi();
    setOperatorStatus("Auto Talk active");
    setLatestUpdate(
      state.pendingApprovalTask
        ? "Awaiting yes/no confirmation."
        : "Speak naturally. I will confirm before executing."
    );
    scheduleAutoTalk(180);
  } catch (error) {
    const friendly = normalizeMicError(error);
    setOperatorStatus("Microphone blocked");
    setLatestUpdate(friendly);
    appendMessage("system", friendly);
    syncMicControls();
  }
}

function stopAutoTalk(showStatus = true) {
  state.autoTalkEnabled = false;
  if (state.autoTalkResumeTimer) {
    clearTimeout(state.autoTalkResumeTimer);
    state.autoTalkResumeTimer = null;
  }
  stopAutoTalkMonitor();
  if (state.autoTalkRecorder && state.autoTalkRecorder.state === "recording") {
    try {
      state.autoTalkRecorder.stop();
    } catch (_error) {
      // Ignore stop errors.
    }
  }
  state.autoTalkRecorder = null;
  state.autoTalkChunks = [];
  state.autoTalkBusy = false;
  updateAutoTalkUi();
  if (showStatus && state.sessionId) {
    setOperatorStatus("Connected");
    setLatestUpdate("Auto Talk paused.");
  }
}

function scheduleAutoTalk(delayMs = AUTO_VOICE_RESTART_MS) {
  if (!state.autoTalkEnabled || !state.sessionId) return;
  if (state.pendingIncoming || state.autoTalkBusy) return;
  if (state.autoTalkResumeTimer) {
    clearTimeout(state.autoTalkResumeTimer);
  }
  state.autoTalkResumeTimer = setTimeout(() => {
    state.autoTalkResumeTimer = null;
    startAutoTalkSegment().catch((error) => {
      appendMessage("system", normalizeError(error));
      stopAutoTalk(false);
    });
  }, delayMs);
}

async function startAutoTalkSegment() {
  if (!state.autoTalkEnabled || !state.sessionId) return;
  if (state.pendingIncoming || state.autoTalkBusy) return;
  if (state.autoTalkRecorder && state.autoTalkRecorder.state === "recording") return;
  if (!state.stream) return;

  state.autoTalkChunks = [];
  state.autoTalkSpeechDetected = false;
  state.autoTalkStartedAt = performance.now();
  state.autoTalkLastVoiceAt = state.autoTalkStartedAt;

  const recorderOptions = chooseRecorderOptions();
  const recorder = new MediaRecorder(state.stream, recorderOptions);
  state.autoTalkRecorder = recorder;
  recorder.ondataavailable = (evt) => {
    if (evt.data && evt.data.size > 0) {
      state.autoTalkChunks.push(evt.data);
    }
  };
  recorder.onstop = async () => {
    const mimeType = recorder.mimeType || "audio/webm";
    const hadSpeech = state.autoTalkSpeechDetected;
    state.autoTalkRecorder = null;
    stopAutoTalkMonitor();
    updateAutoTalkUi();
    if (!state.autoTalkEnabled || !state.sessionId) return;
    const blob = new Blob(state.autoTalkChunks, { type: mimeType });
    state.autoTalkChunks = [];

    if (!hadSpeech || blob.size < 900) {
      scheduleAutoTalk(200);
      return;
    }

    await submitVoiceBlob(blob, { source: "auto" });
    scheduleAutoTalk(AUTO_VOICE_RESTART_MS);
  };

  recorder.start(250);
  updateAutoTalkUi();
  monitorAutoTalk();
}

function monitorAutoTalk() {
  stopAutoTalkMonitor();

  const tick = () => {
    if (!state.autoTalkEnabled || !state.autoTalkRecorder || state.autoTalkRecorder.state !== "recording") {
      return;
    }
    const analyser = state.autoTalkAnalyser;
    const data = state.autoTalkData;
    const now = performance.now();

    if (analyser && data) {
      analyser.getByteTimeDomainData(data);
      let sumSquares = 0;
      for (let i = 0; i < data.length; i += 1) {
        const centered = (data[i] - 128) / 128;
        sumSquares += centered * centered;
      }
      const rms = Math.sqrt(sumSquares / data.length);
      if (rms >= AUTO_VOICE_THRESHOLD) {
        state.autoTalkSpeechDetected = true;
        state.autoTalkLastVoiceAt = now;
      }
    }

    const elapsed = now - state.autoTalkStartedAt;
    const silenceElapsed = now - state.autoTalkLastVoiceAt;
    const shouldStopForSilence =
      state.autoTalkSpeechDetected &&
      elapsed >= AUTO_VOICE_MIN_MS &&
      silenceElapsed >= AUTO_VOICE_SILENCE_MS;
    const shouldStopForMax = elapsed >= AUTO_VOICE_MAX_MS;

    if (shouldStopForSilence || shouldStopForMax) {
      try {
        state.autoTalkRecorder.stop();
      } catch (_error) {
        // Ignore stop race.
      }
      return;
    }
    state.autoTalkRafId = requestAnimationFrame(tick);
  };

  state.autoTalkRafId = requestAnimationFrame(tick);
}

function stopAutoTalkMonitor() {
  if (state.autoTalkRafId) {
    cancelAnimationFrame(state.autoTalkRafId);
    state.autoTalkRafId = 0;
  }
}

async function submitVoiceBlob(blob, options = {}) {
  if (!state.sessionId) return;
  const source = String(options.source || "manual");
  state.autoTalkBusy = source === "auto";

  try {
    setOperatorStatus("Understanding...");
    const transcript = await transcribeVoiceBlob(blob);
    if (!transcript) {
      setLatestUpdate("No clear speech detected.");
      if (source !== "auto") {
        appendMessage("system", "No clear speech detected. Try again.");
      }
      setOperatorStatus("Connected");
      return;
    }

    appendMessage("user", transcript);
    if (state.messageMode === "chat") {
      await sendChatTurn(transcript);
    } else {
      await processTranscriptIntent(transcript);
    }
  } catch (error) {
    appendMessage("system", normalizeError(error));
    setOperatorStatus("Voice failed");
  } finally {
    state.autoTalkBusy = false;
  }
}

async function transcribeVoiceBlob(blob) {
  if (!state.sessionId) return "";
  const response = await fetch(`/api/transcribe/${state.sessionId}`, {
    method: "POST",
    headers: { "Content-Type": blob.type || "application/octet-stream" },
    body: blob,
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Transcription failed.");
  return String(payload.transcript || "").trim();
}

function normalizeIntentText(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isApprovalIntent(text) {
  const t = normalizeIntentText(text);
  if (!t) return false;
  return /^(execute now|run now|confirm execute|execute it|execute this|proceed execute|proceed with execution)(\s+(please|po|na|lang|now))?$/u.test(
    t
  );
}

function isSoftApprovalIntent(text) {
  const t = normalizeIntentText(text);
  if (!t) return false;
  return /^(yes|yeah|yep|confirm|confirmed|approve|approved|proceed|go ahead|do it|oo|opo|sige|ituloy)(\s+(please|po|na|lang|now))?$/u.test(
    t
  );
}

function isRejectionIntent(text) {
  const t = normalizeIntentText(text);
  if (!t) return false;
  return /^(ah\s+)?(no|nope|cancel|stop|wait|hindi|mali|baguhin|iba)(\s+(please|po|na|lang))?$/u.test(
    t
  );
}

function looksTaskLikeUtterance(text) {
  const t = normalizeIntentText(text);
  if (!t) return false;
  const signals = [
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
    "app",
    "website",
    "api",
    "server",
    "database",
    "port",
    "gemini",
    "ollama",
    "task",
    "todo",
  ];
  if (signals.some((signal) => t.includes(signal))) return true;
  return /\b\d{2,5}\b/.test(t) && /\b(port|server|run|listen)\b/.test(t);
}

async function processTranscriptIntent(transcript) {
  if (!state.sessionId) return;
  const spoken = String(transcript || "").trim();
  if (!spoken) return;

  if (state.pendingApprovalTask) {
    if (isApprovalIntent(spoken)) {
      await executeApprovedTask();
      return;
    }
    if (isSoftApprovalIntent(spoken)) {
      const line =
        "Master E, copy. For safety, say execute now to run this task, or no to cancel.";
      appendMessage("assistant", line);
      setOperatorStatus("Awaiting final execute");
      setLatestUpdate("Say execute now to run, or no to cancel.");
      await safePlaySpeechLine(line);
      return;
    }
    if (isRejectionIntent(spoken)) {
      state.pendingApprovalTask = "";
      const line = "Master E, noted. I cancelled that draft. Please tell me the corrected task.";
      appendMessage("assistant", line);
      setOperatorStatus("Awaiting task");
      setLatestUpdate("Draft cancelled. Speak your corrected request.");
      await safePlaySpeechLine(line);
      return;
    }
    if (looksTaskLikeUtterance(spoken)) {
      await requestInterpretation(spoken, state.pendingApprovalTask);
      return;
    }
    const clarify =
      "Master E, I still have a draft waiting. Please say yes to proceed, no to cancel, or say the revised task clearly.";
    appendMessage("assistant", clarify);
    setOperatorStatus("Awaiting confirmation");
    setLatestUpdate("Waiting for explicit yes/no or revised task.");
    await safePlaySpeechLine(clarify);
    return;
  }

  await requestInterpretation(spoken, "");
}

async function requestInterpretation(transcript, currentDraft = "") {
  if (!state.sessionId) return;
  setOperatorStatus("Understanding...");

  const response = await fetch(`/api/interpret/${state.sessionId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transcript,
      currentDraft,
    }),
  });
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error || "Interpretation failed.");
  }

  if (String(payload.intentType || "").toLowerCase() === "chat") {
    const chatText = String(payload.chatText || "").trim() || "Master E, I am here.";
    if (!currentDraft) {
      state.pendingApprovalTask = "";
    }
    appendMessage("assistant", chatText);
    setOperatorStatus("Connected");
    setLatestUpdate(chatText);
    if (payload.chatAudioBase64) {
      await playServerAudio(payload.chatAudioBase64, payload.chatAudioMimeType);
      return;
    }
    await safePlaySpeechLine(chatText);
    return;
  }

  const proposedTask = String(payload.proposedTask || transcript).trim();
  const confirmationText =
    String(payload.confirmationText || "").trim() ||
    "Master E, confirm ko lang if tama. Say yes to proceed or no to revise.";

  state.pendingApprovalTask = proposedTask;
  appendMessage("assistant", confirmationText);
  setOperatorStatus("Awaiting confirmation");
  setLatestUpdate(confirmationText);

  if (payload.confirmationAudioBase64) {
    await playServerAudio(payload.confirmationAudioBase64, payload.confirmationAudioMimeType);
    return;
  }
  await safePlaySpeechLine(confirmationText);
}

async function executeApprovedTask() {
  if (!state.sessionId) return;
  const taskText = String(state.pendingApprovalTask || "").trim();
  if (!taskText) return;

  state.pendingApprovalTask = "";
  setOperatorStatus("Executing");
  setLatestUpdate("Confirmed. Running task now.");

  const body = { text: taskText };
  if (state.activeJobId) {
    body.updateForJobId = state.activeJobId;
  }

  const response = await fetch(`/api/command-text/${state.sessionId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error || "Execution request failed.");
  }

  if (payload.ackText) {
    appendMessage("assistant", payload.ackText);
    setLatestUpdate(payload.ackText);
  }
  if (payload.ackAudioBase64) {
    await playServerAudio(payload.ackAudioBase64, payload.ackAudioMimeType);
  }
  if (payload.jobId) {
    state.activeJobId = payload.jobId;
    updateTaskLogsLink();
  }
  refreshTaskLogs();
}

async function toggleVoiceInputRecording(event) {
  event.preventDefault();
  if (!state.sessionId) {
    appendMessage("system", "Start a call first so I can transcribe into your message.");
    return;
  }

  if (state.composeRecorder && state.composeRecorder.state === "recording") {
    state.composeRecorder.stop();
    elements.voiceInputBtn.classList.remove("recording");
    setOperatorStatus("Transcribing voice note...");
    return;
  }

  const micCheck = getLiveMicSupportStatus();
  if (!micCheck.ok) {
    setOperatorStatus("Microphone blocked");
    setLatestUpdate(micCheck.reason);
    appendMessage("system", micCheck.reason);
    return;
  }
  if (!window.MediaRecorder) {
    appendMessage("system", "MediaRecorder is not supported on this browser.");
    return;
  }

  try {
    const mediaDevices =
      typeof navigator !== "undefined" && navigator && navigator.mediaDevices
        ? navigator.mediaDevices
        : null;
    const getUserMedia = mediaDevices && typeof mediaDevices.getUserMedia === "function"
      ? mediaDevices.getUserMedia.bind(mediaDevices)
      : null;
    if (!getUserMedia) {
      throw new Error("Live microphone capture is not supported here.");
    }

    if (!state.composeStream) {
      state.composeStream = await getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    }

    state.composeChunks = [];
    const recorderOptions = chooseRecorderOptions();
    state.composeRecorder = new MediaRecorder(state.composeStream, recorderOptions);

    state.composeRecorder.ondataavailable = (evt) => {
      if (evt.data && evt.data.size > 0) {
        state.composeChunks.push(evt.data);
      }
    };

    state.composeRecorder.onstop = async () => {
      elements.voiceInputBtn.classList.remove("recording");
      const mimeType = state.composeRecorder.mimeType || "audio/webm";
      const blob = new Blob(state.composeChunks, { type: mimeType });
      state.composeChunks = [];
      await submitVoiceBlob(blob, { source: "manual" });
    };

    state.composeRecorder.start();
    elements.voiceInputBtn.classList.add("recording");
    setOperatorStatus("Recording voice...");
  } catch (error) {
    elements.voiceInputBtn.classList.remove("recording");
    appendMessage("system", normalizeMicError(error));
  }
}

function getLiveMicSupportStatus() {
  const mediaDevices =
    typeof navigator !== "undefined" && navigator && navigator.mediaDevices
      ? navigator.mediaDevices
      : null;
  if (!mediaDevices || typeof mediaDevices.getUserMedia !== "function") {
    return {
      ok: false,
      reason: "Live microphone capture is not supported here. Use Record Clip.",
    };
  }
  const isLocal =
    location.hostname === "localhost" ||
    location.hostname === "127.0.0.1" ||
    location.hostname === "[::1]";
  if (!window.isSecureContext && !isLocal) {
    return {
      ok: false,
      reason:
        "Browser blocks live mic on non-HTTPS pages. Use Record Clip or open this app over HTTPS.",
    };
  }
  return { ok: true, reason: "" };
}

function syncMicControls() {
  const micStatus = getLiveMicSupportStatus();
  if (!micStatus.ok && state.autoTalkEnabled) {
    stopAutoTalk(false);
  }
  elements.talkBtn.disabled = !micStatus.ok;
  elements.talkBtn.classList.toggle("is-disabled", !micStatus.ok);
  elements.recordClipBtn.classList.toggle("hidden", micStatus.ok);
  updateAutoTalkUi();
}

function normalizeMicError(error) {
  const name = String(error && error.name ? error.name : "");
  const message = String(error && error.message ? error.message : error || "").toLowerCase();
  if (name === "NotAllowedError") {
    return "Microphone permission denied. Enable it in browser settings or use Record Clip.";
  }
  if (name === "NotFoundError") {
    return "No microphone detected on this device.";
  }
  if (name === "NotReadableError") {
    return "Microphone is busy in another app.";
  }
  if (message.includes("getusermedia")) {
    return "Live microphone capture is not available in this browser context. Use Record Clip.";
  }
  return normalizeError(error);
}

function openMicFallbackCapture() {
  if (!state.sessionId) {
    appendMessage("system", "Start a call before recording a clip.");
    return;
  }
  elements.micFallbackInput.value = "";
  elements.micFallbackInput.click();
}

async function onMicFallbackCapture(event) {
  const input = event.target;
  if (!input || !input.files || !input.files[0]) return;

  const file = input.files[0];
  setOperatorStatus("Uploading recorded clip...");
  setLatestUpdate("Sending fallback audio.");
  await submitVoiceBlob(file);
}

async function submitMessage(event) {
  event.preventDefault();

  if (!state.sessionId) {
    appendMessage("system", "Start a call first so I can authenticate this session.");
    return;
  }

  const message = elements.messageInput.value.trim();
  if (!message) return;
  elements.messageInput.value = "";
  appendMessage("user", message);

  elements.sendMessageBtn.disabled = true;
  try {
    if (state.messageMode === "chat") {
      await sendChatTurn(message);
    } else {
      await processTranscriptIntent(message);
    }
  } catch (error) {
    appendMessage("system", normalizeError(error));
    setOperatorStatus("Message failed");
  } finally {
    elements.sendMessageBtn.disabled = false;
  }
}

async function sendChatTurn(message) {
  if (!state.sessionId) return;
  const response = await fetch(`/api/chat/${state.sessionId}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || "Chat failed.");

  const replyText = String(payload.replyText || "I am here.").trim() || "I am here.";
  appendMessage("assistant", replyText);
  setOperatorStatus("Connected");
  setLatestUpdate(replyText);
  if (payload.replyAudioBase64) {
    await playServerAudio(payload.replyAudioBase64, payload.replyAudioMimeType);
  }
}

async function answerIncoming() {
  if (!state.pendingIncoming) return;
  const payload = state.pendingIncoming;
  state.pendingIncoming = null;
  elements.incoming.classList.add("hidden");
  stopRingtone();

  const summary = payload.summaryText || "Task completed.";
  appendMessage("assistant", summary);
  setLatestUpdate(summary);
  setOperatorStatus(payload.status === "failed" ? "Task failed" : "Connected");
  setTab("messages");

  if (payload.audioBase64) {
    await playServerAudio(payload.audioBase64, payload.audioMimeType);
  }
  if (state.autoTalkResumeAfterIncoming && state.sessionId) {
    state.autoTalkResumeAfterIncoming = false;
    await startAutoTalk();
  }
}

async function dismissIncoming() {
  state.pendingIncoming = null;
  elements.incoming.classList.add("hidden");
  stopRingtone();
  setOperatorStatus("Connected");
  if (state.autoTalkResumeAfterIncoming && state.sessionId) {
    state.autoTalkResumeAfterIncoming = false;
    await startAutoTalk();
  }
}

function appendMessage(role, text) {
  const raw = String(text || "").trim();
  if (!raw) return;
  const node = document.createElement("article");
  node.className = `message ${role}`;
  node.textContent =
    raw.length > MAX_MESSAGE_CHARS ? `${raw.slice(0, MAX_MESSAGE_CHARS).trim()}...` : raw;
  elements.messageLog.appendChild(node);
  while (elements.messageLog.children.length > MAX_RENDERED_MESSAGES) {
    elements.messageLog.removeChild(elements.messageLog.firstElementChild);
  }
  elements.messageLog.scrollTop = elements.messageLog.scrollHeight;
}

function setOperatorStatus(text) {
  elements.operatorStatus.textContent = text;
}

function setLatestUpdate(text) {
  elements.latestUpdate.textContent = text;
}

function normalizeError(error) {
  const message =
    error && typeof error.message === "string"
      ? error.message
      : String(error || "Unknown error.");
  if (/getUserMedia/i.test(message)) {
    return "Live microphone capture is not available in this browser context. Use Record Clip.";
  }
  return message;
}

function chooseRecorderOptions() {
  if (!window.MediaRecorder || typeof MediaRecorder.isTypeSupported !== "function") {
    return {};
  }
  const preferred = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
  ];
  for (const mimeType of preferred) {
    if (MediaRecorder.isTypeSupported(mimeType)) {
      return { mimeType };
    }
  }
  return {};
}

function playServerAudio(base64, mimeType) {
  if (!base64) return Promise.resolve();
  if (mimeType && /^audio\/l16/i.test(mimeType)) {
    return playLinear16Audio(base64, mimeType).catch(() => {
      appendMessage("system", "Audio playback blocked. Tap screen and try again.");
    });
  }

  return new Promise((resolve) => {
    const src = `data:${mimeType || "audio/mpeg"};base64,${base64}`;
    const audio = new Audio(src);
    const done = () => {
      audio.onended = null;
      audio.onerror = null;
      resolve();
    };
    audio.onended = done;
    audio.onerror = done;
    const playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === "function") {
      playPromise.catch(() => {
        appendMessage("system", "Tap once on the screen to allow audio playback.");
        done();
      });
    }
  });
}

function getVoiceContext() {
  if (!state.voiceContext) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      throw new Error("AudioContext is not supported.");
    }
    state.voiceContext = new AudioCtx();
  }
  return state.voiceContext;
}

function parseLinear16Rate(mimeType) {
  const match = /rate\s*=\s*(\d+)/i.exec(String(mimeType || ""));
  const rate = match ? Number(match[1]) : 24000;
  return Number.isFinite(rate) && rate > 0 ? rate : 24000;
}

function decodeBase64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function playLinear16Audio(base64, mimeType) {
  const bytes = decodeBase64ToBytes(base64);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  if (sampleCount <= 0) {
    throw new Error("Empty PCM payload.");
  }

  const sampleRate = parseLinear16Rate(mimeType);
  const audioCtx = getVoiceContext();
  if (audioCtx.state === "suspended") {
    await audioCtx.resume();
  }

  const audioBuffer = audioCtx.createBuffer(1, sampleCount, sampleRate);
  const channel = audioBuffer.getChannelData(0);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  for (let i = 0; i < sampleCount; i += 1) {
    const sample = view.getInt16(i * 2, true);
    channel[i] = sample / 32768;
  }

  const source = audioCtx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(audioCtx.destination);
  await new Promise((resolve) => {
    source.onended = resolve;
    source.start();
  });
}

async function safePlaySpeechLine(text) {
  if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
    return;
  }
  const spoken = String(text || "").trim();
  if (!spoken) return;
  await new Promise((resolve) => {
    const utterance = new SpeechSynthesisUtterance(spoken);
    utterance.rate = 1;
    utterance.pitch = 1;
    utterance.onend = () => resolve();
    utterance.onerror = () => resolve();
    window.speechSynthesis.speak(utterance);
  });
}

function startRingtone() {
  if (!state.ringAudio) {
    state.ringAudio = new Audio(RINGTONE_SRC);
    state.ringAudio.loop = true;
    state.ringAudio.preload = "auto";
  }

  state.ringAudio.currentTime = 0;
  const playPromise = state.ringAudio.play();
  if (playPromise && typeof playPromise.catch === "function") {
    playPromise.catch(() => {
      startFallbackRingtone();
    });
  }

  if (!state.ringVibrateInterval) {
    if (navigator.vibrate) navigator.vibrate([100, 80, 120]);
    state.ringVibrateInterval = setInterval(() => {
      if (navigator.vibrate) navigator.vibrate([100, 80, 120]);
    }, 1600);
  }
}

function stopRingtone() {
  if (state.ringVibrateInterval) {
    clearInterval(state.ringVibrateInterval);
    state.ringVibrateInterval = null;
  }

  if (state.ringAudio) {
    state.ringAudio.pause();
    try {
      state.ringAudio.currentTime = 0;
    } catch (_error) {
      // Ignore seek issues.
    }
  }
  stopFallbackRingtone();
}

function startFallbackRingtone() {
  if (state.ringFallbackInterval) return;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;

  state.ringFallbackContext = new Ctx();
  const ping = () => {
    ringTone(state.ringFallbackContext, 880, 0.12);
    setTimeout(() => ringTone(state.ringFallbackContext, 660, 0.12), 180);
  };
  ping();
  state.ringFallbackInterval = setInterval(ping, 1300);
}

function stopFallbackRingtone() {
  if (state.ringFallbackInterval) {
    clearInterval(state.ringFallbackInterval);
    state.ringFallbackInterval = null;
  }
  if (state.ringFallbackContext) {
    state.ringFallbackContext.close().catch(() => {});
    state.ringFallbackContext = null;
  }
}

function ringTone(context, frequency, lengthSeconds) {
  const osc = context.createOscillator();
  const gain = context.createGain();
  osc.type = "sine";
  osc.frequency.value = frequency;
  gain.gain.setValueAtTime(0.0001, context.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.09, context.currentTime + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + lengthSeconds);
  osc.connect(gain).connect(context.destination);
  osc.start();
  osc.stop(context.currentTime + lengthSeconds + 0.02);
}

function stopRecorderStream() {
  if (state.autoTalkResumeTimer) {
    clearTimeout(state.autoTalkResumeTimer);
    state.autoTalkResumeTimer = null;
  }
  stopAutoTalkMonitor();
  if (state.autoTalkRecorder && state.autoTalkRecorder.state === "recording") {
    state.autoTalkRecorder.stop();
  }
  state.autoTalkRecorder = null;
  state.autoTalkChunks = [];
  state.recorder = null;
  if (!state.stream) return;
  for (const track of state.stream.getTracks()) {
    track.stop();
  }
  state.stream = null;
  if (state.autoTalkSource) {
    try {
      state.autoTalkSource.disconnect();
    } catch (_error) {
      // Ignore disconnect errors.
    }
  }
  if (state.autoTalkAnalyser) {
    try {
      state.autoTalkAnalyser.disconnect();
    } catch (_error) {
      // Ignore disconnect errors.
    }
  }
  state.autoTalkSource = null;
  state.autoTalkAnalyser = null;
  state.autoTalkData = null;
}

function stopComposeRecorderStream() {
  if (state.composeRecorder && state.composeRecorder.state === "recording") {
    state.composeRecorder.stop();
  }
  state.composeRecorder = null;
  if (!state.composeStream) return;
  for (const track of state.composeStream.getTracks()) {
    track.stop();
  }
  state.composeStream = null;
  state.composeChunks = [];
  elements.voiceInputBtn.classList.remove("recording");
}
