"use strict";

const DIAL_CODE = "26229";
const MAX_DIAL_LENGTH = 12;
const MAX_MESSAGES = 120;
const BASE_PATH = location.pathname.startsWith("/bobby/") || location.pathname === "/bobby"
  ? "/bobby"
  : "";

const state = {
  dialed: "",
  sessionId: null,
  busy: false,
};

const elements = {
  dialView: document.getElementById("dialView"),
  operatorView: document.getElementById("operatorView"),
  dialDisplay: document.getElementById("dialDisplay"),
  statusText: document.getElementById("statusText"),
  keypad: document.getElementById("keypad"),
  callBtn: document.getElementById("callBtn"),
  clearBtn: document.getElementById("clearBtn"),
  hangupBtn: document.getElementById("hangupBtn"),
  operatorSub: document.getElementById("operatorSub"),
  log: document.getElementById("log"),
  promptForm: document.getElementById("promptForm"),
  promptInput: document.getElementById("promptInput"),
  sendBtn: document.getElementById("sendBtn"),
  resultImage: document.getElementById("resultImage"),
  downloadLink: document.getElementById("downloadLink"),
};

init();

function init() {
  applyDeviceProfile();
  window.addEventListener("resize", applyDeviceProfile, { passive: true });
  window.addEventListener("orientationchange", applyDeviceProfile, { passive: true });

  elements.keypad.addEventListener("click", onKeypadClick);
  elements.callBtn.addEventListener("click", startCall);
  elements.clearBtn.addEventListener("click", removeLastDialChar);
  elements.hangupBtn.addEventListener("click", endCall);
  elements.promptForm.addEventListener("submit", submitPrompt);
  renderDial();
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
  if (state.dialed.length >= MAX_DIAL_LENGTH) return;
  state.dialed += String(button.dataset.value || "");
  renderDial();
}

function removeLastDialChar() {
  if (!state.dialed) return;
  state.dialed = state.dialed.slice(0, -1);
  renderDial();
}

function renderDial() {
  elements.dialDisplay.textContent = state.dialed
    ? state.dialed.split("").join(" ")
    : "_ _ _ _ _";
}

async function startCall() {
  if (state.busy || state.sessionId) return;
  state.busy = true;
  elements.statusText.textContent = "Calling Bobby...";

  try {
    const response = await fetch(`${BASE_PATH}/api/call/start`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dialCode: state.dialed }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Call failed.");

    state.sessionId = payload.sessionId;
    elements.dialView.classList.add("hidden");
    elements.operatorView.classList.remove("hidden");
    elements.operatorSub.textContent = "Connected. Describe an image and I will render it.";
    appendMessage("assistant", payload.greeting || "Master E, Bobby is online.");
  } catch (error) {
    elements.statusText.textContent = normalizeError(error);
  } finally {
    state.busy = false;
  }
}

async function endCall() {
  if (!state.sessionId) return;
  try {
    await fetch(`${BASE_PATH}/api/call/end`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: state.sessionId }),
    });
  } catch (_error) {
    // Ignore.
  }

  state.sessionId = null;
  state.dialed = "";
  renderDial();
  elements.log.innerHTML = "";
  elements.resultImage.src = "";
  elements.resultImage.classList.add("hidden");
  elements.downloadLink.href = "";
  elements.downloadLink.classList.add("hidden");
  elements.operatorView.classList.add("hidden");
  elements.dialView.classList.remove("hidden");
  elements.statusText.textContent = `Operator idle. Dial ${DIAL_CODE}.`;
}

async function submitPrompt(event) {
  event.preventDefault();
  if (!state.sessionId || state.busy) return;

  const prompt = elements.promptInput.value.trim();
  if (!prompt) return;
  elements.promptInput.value = "";
  appendMessage("user", prompt);

  state.busy = true;
  elements.sendBtn.disabled = true;
  elements.operatorSub.textContent = "Generating image...";

  try {
    const response = await fetch(`${BASE_PATH}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: state.sessionId,
        prompt,
      }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Generation failed.");

    appendMessage("assistant", payload.summary || "Render complete.");
    appendMessage("system", `Bobby prompt: ${payload.bobbyPrompt}`);

    const imageUrl = resolveAssetPath(payload.imageUrl || "");
    elements.resultImage.src = imageUrl;
    elements.resultImage.classList.remove("hidden");
    elements.downloadLink.href = imageUrl;
    elements.downloadLink.classList.remove("hidden");
    elements.downloadLink.textContent = `Open ${payload.fileName}`;

    elements.operatorSub.textContent = `Done on ${payload.device} with ${payload.model}.`;
  } catch (error) {
    appendMessage("system", normalizeError(error));
    elements.operatorSub.textContent = "Generation failed.";
  } finally {
    state.busy = false;
    elements.sendBtn.disabled = false;
  }
}

function appendMessage(role, text) {
  const message = document.createElement("article");
  message.className = `message ${role}`;
  message.textContent = String(text || "").trim();
  elements.log.appendChild(message);

  while (elements.log.children.length > MAX_MESSAGES) {
    elements.log.removeChild(elements.log.firstElementChild);
  }
  elements.log.scrollTop = elements.log.scrollHeight;
}

function resolveAssetPath(pathname) {
  const clean = String(pathname || "").trim();
  if (!clean) return "";
  if (/^https?:\/\//i.test(clean) || clean.startsWith("data:")) return clean;
  const normalized = clean.startsWith("/") ? clean : `/${clean}`;
  return BASE_PATH ? `${BASE_PATH}${normalized}` : normalized;
}

function normalizeError(error) {
  if (error && typeof error.message === "string") return error.message;
  return String(error || "Unknown error.");
}
