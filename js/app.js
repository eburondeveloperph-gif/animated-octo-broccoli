import { initializeApp } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js";
import {
  getDatabase,
  ref,
  push,
  onChildAdded,
  onChildRemoved,
  onValue,
  onDisconnect,
  remove,
  get,
  set,
} from "https://www.gstatic.com/firebasejs/10.7.1/firebase-database.js";
import {
  createClient,
  LiveTranscriptionEvents,
} from "https://cdn.jsdelivr.net/npm/@deepgram/sdk@3/+esm";
import { LANGUAGES } from "./languages.js";

// --- CREDENTIALS ---
const CREDENTIALS = {
  DEEPGRAM: "ebdf545081ef6fe55b3adbba10cd8dfa3dc606ab",
  INWORLD_BASIC_AUTH:
    "Z2RsSVZ1SUIzWGZZUmFrREUxc3ZaZHQxQXZZYlZSRko6cjF0ZWd3d3hPTDRETjBWZ2Zvdm1hUHpzWGtQdlc0UHByalJKUXp3VE5sR3Via2t2Nm11dDFWelZKbDBOY2xPSQ==",
  INWORLD_MODEL_ID: "inworld-tts-1.5-max",
  INWORLD_VOICES: {
    default: "Erik",
  },
  FIREBASE: {
    apiKey: "AIzaSyC93B2GgE3HzaWl5gW_mRroobQybaZNFJs",
    authDomain: "macx-5feca.firebaseapp.com",
    databaseURL:
      "https://macx-5feca-default-rtdb.asia-southeast1.firebasedatabase.app",
    projectId: "macx-5feca",
    storageBucket: "macx-5feca.appspot.com",
    messagingSenderId: "123456789012",
    appId: "1:123456789012:web:abcdef1234567890abcdef",
  },
};

const INWORLD_DEFAULT_VOICE = CREDENTIALS.INWORLD_VOICES.default;
const INWORLD_VOICES_ALL = LANGUAGES.reduce(
  (acc, { code }) => {
    const baseCode = code.split("-")[0];
    acc[code] =
      CREDENTIALS.INWORLD_VOICES[code] ||
      CREDENTIALS.INWORLD_VOICES[baseCode] ||
      INWORLD_DEFAULT_VOICE;
    return acc;
  },
  { ...CREDENTIALS.INWORLD_VOICES },
);

class SuccesApp {
  constructor() {
    this.app = initializeApp(CREDENTIALS.FIREBASE);
    this.db = getDatabase(this.app);

    this.state = {
      role: null,
      room: "",
      name: "",
      gender: "Male",
      lang: "en",
      isMicActive: false, // teacher mic
      isTTSActive: false,
      audioQueue: [],
      isAudioPlaying: false,
      audioSeq: 0,
      audioPrefetch: null,
      audioPrefetchPromise: null,
      preparedAudio: null,
      audioGateUntil: 0,
      // Audio device settings
      selectedMicId: localStorage.getItem("succes_mic_id") || "",
      selectedSpeakerId: localStorage.getItem("succes_speaker_id") || "",
    };

    this.permissionState = {
      mic: false,
      notifications: false,
      clipboard: false,
      autoplay: false,
    };

    // Audio devices cache
    this.audioDevices = {
      microphones: [],
      speakers: [],
    };

    // Mic test state
    this.micTest = {
      stream: null,
      analyser: null,
      animationFrame: null,
    };

    // Teacher Deepgram
    this.dgClient = null;
    this.dgSocket = null;
    this.mediaRecorder = null;
    this.wakeLock = null;

    // Audio constraints for voice focus and noise cancellation
    this.audioConstraints = {
      audio: {
        echoCancellation: { ideal: true },
        noiseSuppression: { ideal: true },
        autoGainControl: { ideal: true },
        voiceIsolation: { ideal: true },
        suppressLocalAudioPlayback: { ideal: true },
        channelCount: { ideal: 1 },
        sampleRate: { ideal: 16000 },
        sampleSize: { ideal: 16 },
      },
    };

    // Apply saved microphone device if set
    if (this.state.selectedMicId) {
      this.audioConstraints.audio.deviceId = {
        exact: this.state.selectedMicId,
      };
    }

    // Student mic/request flow state
    this.student = {
      requestPending: false,
      approved: false,
      recording: false,
      approvalKey: null,
      chatRequestPending: false,
      chatApproved: false,
      pushToTalkBound: false,

      dgClient: null,
      dgSocket: null,
      mediaRecorder: null,
      mediaStream: null,
      finalParts: [],
      lastInterim: "",
      vadTimeout: null,
      suspendRecognition: false,
      wasRecordingBeforeTTS: false,
    };

    this.bindAll();
    this.init();
  }

  formatTranscriptForDisplay(text) {
    return String(text || "").replaceAll(".", ",,");
  }

  formatTextForTTS(text) {
    return String(text || "").replaceAll(",,", ".");
  }

  resolveDeepgramLang(langCode) {
    const base = String(langCode || "").split("-")[0];
    const map = {
      fil: "tl",
      yue: "zh",
      "zh-CN": "zh",
      "zh-TW": "zh",
      "pt-BR": "pt",
      "pt-PT": "pt",
      "fr-CA": "fr",
      "nl-BE": "nl",
    };
    return map[langCode] || map[base] || base || "en";
  }

  saveState() {
    localStorage.setItem(
      "orbit_session",
      JSON.stringify({
        role: this.state.role,
        room: this.state.room,
        name: this.state.name,
        lang: this.state.lang,
        currentView: this.state.currentView,
      }),
    );
  }

  clearState() {
    localStorage.removeItem("orbit_session");
  }

  bindAll() {
    [
      "startSession",
      "logout",
      "toggleMic",
      "sendQuestion",
      "toggleModal",
      "sendReaction",
      "toggleTTS",
      "requestNativePermissions",
      "setupAutoplayUnlock",
      "unlockAudio",
      "handleStudentMicAction",
      "approveMicRequest",
      "sendRaiseHandRequest",
      "openChatModal",
      "sendStudentChat",
      "approveChatRequest",
      "revokeMic",
      "revokeChat",
      "kickStudent",
      "switchTeacherTab",
      "clearNotifications",
      "refreshDevices",
      "setMicDevice",
      "setSpeakerDevice",
      "testMic",
      "testSpeaker",
      "renderLobbyInvite",
      "copyInviteLink",
      "shareInviteWhatsApp",
      "denyMicRequest",
      "denyChatRequest",
      "toggleMessageAudio",
      "installApp",
      "dismissInstall",
      "checkInstallState",
      "requestPermission",
      "grantPermission",
      "denyPermission",
      "enableStudentControls",
    ].forEach((m) => (this[m] = this[m].bind(this)));
    this.deferredPrompt = null;
    this.permissionCallback = null;
    this.studentControlsEnabled = false;
  }

  init() {
    globalThis.App = this;

    // Check install state for PWA banner
    try {
      this.checkInstallState();
    } catch (e) {
      console.log("Install check skipped");
    }

    const saved = localStorage.getItem("orbit_session");
    if (!saved) {
      globalThis.location.href = "auth.html";
      return;
    }

    try {
      const data = JSON.parse(saved);
      if (!data.role || !data.room) {
        globalThis.location.href = "auth.html";
        return;
      }

      this.state = { ...this.state, ...data };

      if (this.state.role === "student" && this.state.room) {
        this.initStudent();
        this.switchView(this.state.currentView || "view-student");
      } else if (this.state.role === "teacher" && this.state.room) {
        if (this.state.currentView === "view-teacher") {
          this.initTeacher();
          this.switchView("view-teacher");
        } else {
          document.getElementById("lobby-code").innerText = this.state.room;
          this.renderLobbyInvite();
          this.switchView("view-lobby");
        }
      }
    } catch (e) {
      this.clearState();
      globalThis.location.href = "auth.html";
      return;
    }

    this.requestNativePermissions().catch((err) =>
      console.warn("Permission request failed", err),
    );
    this.setupAutoplayUnlock();
    this.registerServiceWorker();
  }

  switchView(viewId) {
    this.state.currentView = viewId;
    this.saveState();

    document.querySelectorAll("section").forEach((el) => {
      el.classList.remove("view-active");
      el.classList.add("view-hidden");
    });
    const target = document.getElementById(viewId);
    setTimeout(() => {
      if (target) {
        target.classList.remove("view-hidden");
        target.classList.add("view-active");
      }
    }, 50);
  }

  getInviteUrl() {
    const room = this.state.room;
    if (!room) return "";
    const url = new URL("auth.html", globalThis.location.href);
    url.searchParams.set("room", room);
    return url.toString();
  }

  renderLobbyInvite() {
    const room = this.state.room;
    if (!room) return;
    const qrContainer = document.getElementById("lobby-qr");
    if (!qrContainer) return;
    if (!globalThis.QRCode) return;
    const inviteUrl = this.getInviteUrl();
    qrContainer.innerHTML = "";
    new globalThis.QRCode(qrContainer, {
      text: inviteUrl,
      width: 180,
      height: 180,
      colorDark: "#0f172a",
      colorLight: "#f8fafc",
      correctLevel:
        globalThis.QRCode.CorrectLevel?.M || globalThis.QRCode.CorrectLevel?.L,
    });
  }

  registerServiceWorker() {
    if ("serviceWorker" in navigator) {
      if (location.protocol === "http:" || location.protocol === "https:") {
        navigator.serviceWorker
          .register("./sw.js")
          .catch((err) => console.log("SW failed", err));
      }
    }
  }

  async requestNativePermissions() {
    await this.requestMicPermission();
    await this.requestNotificationPermission();
    await this.requestClipboardPermission();
  }

  async requestMicPermission() {
    if (!navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia(
        this.audioConstraints,
      );
      stream.getTracks().forEach((t) => t.stop());
      this.permissionState.mic = true;
    } catch (e) {
      this.permissionState.mic = false;
      this.showToast("Mic permission required", "error");
    }
  }

  async requestNotificationPermission() {
    if (!("Notification" in globalThis)) return;
    try {
      const result = await Notification.requestPermission();
      this.permissionState.notifications = result === "granted";
    } catch (e) {
      this.permissionState.notifications = false;
    }
  }

  async requestClipboardPermission() {
    if (!navigator.permissions?.query) return;
    try {
      const status = await navigator.permissions.query({
        name: "clipboard-write",
      });
      this.permissionState.clipboard = status.state === "granted";
    } catch (e) {
      this.permissionState.clipboard = false;
    }
  }

  setupAutoplayUnlock() {
    const unlock = () => this.unlockAudio();
    const opts = { once: true, passive: true, capture: true };
    document.addEventListener("pointerdown", unlock, opts);
    document.addEventListener("touchstart", unlock, opts);
    document.addEventListener("click", unlock, opts);
    document.addEventListener("keydown", unlock, opts);
  }

  async unlockAudio() {
    if (this.permissionState.autoplay) return;
    try {
      const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      if (ctx.state === "suspended") await ctx.resume();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      gain.gain.value = 0.00001;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.01);
      this.permissionState.autoplay = true;
      setTimeout(() => ctx.close?.(), 50);
    } catch (e) {
      this.permissionState.autoplay = false;
    }
  }

  toggleModal(type) {
    const modal = document.getElementById(`modal-${type}`);
    const modalIds = {
      history: { bdId: "history-backdrop", panelId: "history-panel" },
      chat: { bdId: "chat-backdrop", panelId: "chat-panel" },
      notifications: {
        bdId: "notifications-backdrop",
        panelId: "notifications-panel",
      },
      settings: { bdId: "settings-backdrop", panelId: "settings-panel" },
      default: { bdId: "modal-backdrop", panelId: "modal-panel" },
    };
    const { bdId, panelId } = modalIds[type] || modalIds.default;
    const bd = document.getElementById(bdId);
    const panel = document.getElementById(panelId);

    if (!modal || !bd || !panel) return;

    if (modal.classList.contains("hidden")) {
      modal.classList.remove("hidden");
      if (type === "history") this.loadHistory();
      if (type === "settings") this.loadAudioDevices();
      setTimeout(() => {
        bd.style.opacity = "1";
        const isMobile = globalThis.innerWidth < 768;
        panel.style.transform = isMobile
          ? "translateY(0)"
          : "translate(-50%, -50%)";
      }, 10);
    } else {
      bd.style.opacity = "0";
      const isMobile = globalThis.innerWidth < 768;
      panel.style.transform = isMobile
        ? "translateY(100%)"
        : "translate(-50%, 0)";
      if (type === "settings") this.stopMicTest();
      setTimeout(() => modal.classList.add("hidden"), 300);
    }
  }

  async loadHistory() {
    const container = document.getElementById("history-content");
    container.innerHTML =
      '<div class="text-center py-20 opacity-50"><i class="fa-solid fa-circle-notch animate-spin text-2xl"></i></div>';

    if (!this.state.room) return;

    try {
      const data = [];
      const [mSnap, qSnap, rSnap] = await Promise.all([
        get(ref(this.db, `chats/${this.state.room}/messages`)),
        get(ref(this.db, `chats/${this.state.room}/questions`)),
        get(ref(this.db, `chats/${this.state.room}/studentResponses`)),
      ]);

      if (mSnap.exists())
        mSnap.forEach((s) =>
          data.push({ ...s.val(), type: "broadcast", ts: s.key }),
        );
      if (qSnap.exists())
        qSnap.forEach((s) =>
          data.push({ ...s.val(), type: "question", ts: s.key }),
        );
      if (rSnap.exists())
        rSnap.forEach((s) =>
          data.push({ ...s.val(), type: "studentSpeech", ts: s.key }),
        );

      data.sort((a, b) => b.ts.localeCompare(a.ts));

      if (data.length === 0) {
        container.innerHTML =
          '<div class="text-center py-20 opacity-30"><p class="text-sm font-bold">No history available</p></div>';
        return;
      }

      container.innerHTML = "";
      for (const item of data) {
        if (this.state.role === "student") {
          if (item.type !== "broadcast") continue;
          const trans = await this.translateText(
            item.text,
            item.lang,
            this.state.lang,
          );
          this.renderHistoryItem(
            container,
            trans,
            item.text,
            "Teacher",
            "broadcast",
          );
          continue;
        }

        if (item.type === "broadcast") {
          this.renderHistoryItem(
            container,
            item.text,
            item.text,
            "You",
            "broadcast",
          );
        } else if (item.type === "question") {
          const trans = await this.translateText(
            item.text,
            item.lang,
            this.state.lang,
          );
          this.renderHistoryItem(
            container,
            trans,
            item.text,
            item.senderName,
            "question",
          );
        } else if (item.type === "studentSpeech") {
          const teacherText =
            item.textForTeacher ||
            (await this.translateText(item.text, item.lang, this.state.lang));
          this.renderHistoryItem(
            container,
            teacherText,
            item.text,
            item.senderName,
            "question",
          );
        }
      }
    } catch (e) {
      container.innerHTML = `<p class="text-center text-red-500 text-xs py-10">Error loading history: ${e.message}</p>`;
    }
  }

  renderHistoryItem(container, text, original, sender, type) {
    const div = document.createElement("div");
    const isBroadcast = type === "broadcast";
    div.className = `p-4 rounded-2xl border ${isBroadcast ? "bg-white border-gray-100" : "bg-blue-50/50 border-blue-100"} animate-slide-up`;
    div.innerHTML = `
            <div class="flex justify-between items-center mb-1">
                <span class="text-[9px] font-black uppercase tracking-tighter ${isBroadcast ? "text-gray-400" : "text-blue-500"}">${sender} • ${isBroadcast ? "Broadcast" : "Entry"}</span>
            </div>
            <p class="text-sm font-semibold text-gray-800 leading-snug">${text}</p>
            <p class="text-[10px] text-gray-400 italic mt-1 truncate">${original}</p>
        `;
    container.appendChild(div);
  }

  // ==================== AUDIO DEVICE MANAGEMENT ====================

  async loadAudioDevices() {
    try {
      // Request permission first to get device labels
      await navigator.mediaDevices.getUserMedia({ audio: true });
      await this.refreshDevices();
    } catch (err) {
      console.error("Error loading audio devices:", err);
      this.showToast("Could not access audio devices", "error");
    }
  }

  async refreshDevices() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();

      this.audioDevices.microphones = devices.filter(
        (d) => d.kind === "audioinput",
      );
      this.audioDevices.speakers = devices.filter(
        (d) => d.kind === "audiooutput",
      );

      this.populateDeviceSelect(
        "mic-select",
        this.audioDevices.microphones,
        this.state.selectedMicId,
      );
      this.populateDeviceSelect(
        "speaker-select",
        this.audioDevices.speakers,
        this.state.selectedSpeakerId,
      );

      this.showToast("Devices refreshed", "success");
    } catch (err) {
      console.error("Error enumerating devices:", err);
      this.showToast("Could not enumerate devices", "error");
    }
  }

  populateDeviceSelect(selectId, devices, selectedId) {
    const select = document.getElementById(selectId);
    if (!select) return;

    select.innerHTML = "";

    if (devices.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent =
        selectId === "speaker-select"
          ? "Default (speaker selection not supported)"
          : "No devices found";
      select.appendChild(opt);
      select.disabled = true;
      return;
    }

    // Check if speaker selection is supported
    if (
      selectId === "speaker-select" &&
      !("setSinkId" in HTMLMediaElement.prototype)
    ) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent =
        "Default (speaker selection not supported on this device)";
      select.appendChild(opt);
      select.disabled = true;
      return;
    }

    select.disabled = false;

    // Add default option
    const defaultOpt = document.createElement("option");
    defaultOpt.value = "";
    defaultOpt.textContent =
      selectId === "mic-select"
        ? "System Default Microphone"
        : "System Default Speaker";
    select.appendChild(defaultOpt);

    devices.forEach((device, idx) => {
      const opt = document.createElement("option");
      opt.value = device.deviceId;
      opt.textContent =
        device.label ||
        `${selectId === "mic-select" ? "Microphone" : "Speaker"} ${idx + 1}`;
      if (device.deviceId === selectedId) {
        opt.selected = true;
      }
      select.appendChild(opt);
    });
  }

  setMicDevice(deviceId) {
    this.state.selectedMicId = deviceId;
    localStorage.setItem("succes_mic_id", deviceId);

    // Update audio constraints with selected device
    if (deviceId) {
      this.audioConstraints.audio.deviceId = { exact: deviceId };
    } else {
      delete this.audioConstraints.audio.deviceId;
    }

    this.showToast("Microphone updated", "success");
  }

  setSpeakerDevice(deviceId) {
    this.state.selectedSpeakerId = deviceId;
    localStorage.setItem("succes_speaker_id", deviceId);
    this.showToast("Speaker updated", "success");
  }

  async testMic() {
    const btn = document.getElementById("mic-test-btn");
    const bars = document.querySelectorAll("#mic-level .mic-bar");

    // If already testing, stop
    if (this.micTest.stream) {
      this.stopMicTest();
      btn.innerHTML = '<i class="fa-solid fa-waveform"></i> Test Microphone';
      return;
    }

    try {
      btn.innerHTML = '<i class="fa-solid fa-stop"></i> Stop Test';

      // Get mic stream with selected device
      const constraints = {
        audio: this.state.selectedMicId
          ? { deviceId: { exact: this.state.selectedMicId } }
          : true,
      };

      this.micTest.stream =
        await navigator.mediaDevices.getUserMedia(constraints);

      // Set up audio analyser
      const audioContext = new (
        globalThis.AudioContext || globalThis.webkitAudioContext
      )();
      const source = audioContext.createMediaStreamSource(this.micTest.stream);
      this.micTest.analyser = audioContext.createAnalyser();
      this.micTest.analyser.fftSize = 32;
      source.connect(this.micTest.analyser);

      const dataArray = new Uint8Array(this.micTest.analyser.frequencyBinCount);

      const updateLevels = () => {
        if (!this.micTest.analyser) return;

        this.micTest.analyser.getByteFrequencyData(dataArray);
        const avg = dataArray.reduce((a, b) => a + b, 0) / dataArray.length;
        const normalized = Math.min(avg / 128, 1);

        bars.forEach((bar, i) => {
          const threshold = (i + 1) / bars.length;
          const isActive = normalized >= threshold * 0.5;
          const isHigh = normalized >= 0.8;

          bar.classList.toggle("active", isActive);
          bar.classList.toggle("high", isActive && isHigh);
          bar.style.height = isActive
            ? `${Math.max(30, normalized * 100)}%`
            : "25%";
        });

        this.micTest.animationFrame = requestAnimationFrame(updateLevels);
      };

      updateLevels();
    } catch (err) {
      console.error("Mic test error:", err);
      this.showToast("Could not test microphone", "error");
      this.stopMicTest();
      btn.innerHTML = '<i class="fa-solid fa-waveform"></i> Test Microphone';
    }
  }

  stopMicTest() {
    if (this.micTest.animationFrame) {
      cancelAnimationFrame(this.micTest.animationFrame);
      this.micTest.animationFrame = null;
    }

    if (this.micTest.stream) {
      this.micTest.stream.getTracks().forEach((track) => track.stop());
      this.micTest.stream = null;
    }

    this.micTest.analyser = null;

    // Reset bars
    const bars = document.querySelectorAll("#mic-level .mic-bar");
    bars.forEach((bar) => {
      bar.classList.remove("active", "high");
      bar.style.height = "";
    });

    const btn = document.getElementById("mic-test-btn");
    if (btn) {
      btn.innerHTML = '<i class="fa-solid fa-waveform"></i> Test Microphone';
    }
  }

  async testSpeaker() {
    const btn = document.getElementById("speaker-test-btn");
    btn.disabled = true;
    btn.innerHTML =
      '<i class="fa-solid fa-circle-notch fa-spin"></i> Playing...';

    try {
      // Create a simple test tone using oscillator
      const audioContext = new (
        globalThis.AudioContext || globalThis.webkitAudioContext
      )();
      const oscillator = audioContext.createOscillator();
      const gainNode = audioContext.createGain();

      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(440, audioContext.currentTime); // A4 note
      gainNode.gain.setValueAtTime(0.3, audioContext.currentTime);

      oscillator.connect(gainNode);
      gainNode.connect(audioContext.destination);

      // Fade out
      gainNode.gain.exponentialRampToValueAtTime(
        0.01,
        audioContext.currentTime + 0.5,
      );

      oscillator.start();
      oscillator.stop(audioContext.currentTime + 0.5);

      // For devices that support setSinkId, try to use selected speaker
      if (
        this.state.selectedSpeakerId &&
        "setSinkId" in HTMLMediaElement.prototype
      ) {
        // Create audio element for speaker test with setSinkId
        const audio = new Audio();
        audio.srcObject = audioContext.createMediaStreamDestination().stream;
        try {
          await audio.setSinkId(this.state.selectedSpeakerId);
        } catch (err) {
          console.warn("Could not set speaker output:", err);
        }
      }

      setTimeout(() => {
        btn.disabled = false;
        btn.innerHTML = '<i class="fa-solid fa-play"></i> Test Speaker';
        this.showToast("Speaker test complete", "success");
      }, 600);
    } catch (err) {
      console.error("Speaker test error:", err);
      btn.disabled = false;
      btn.innerHTML = '<i class="fa-solid fa-play"></i> Test Speaker';
      this.showToast("Could not test speaker", "error");
    }
  }

  // Helper to set audio output on Audio elements
  async setAudioOutputDevice(audioElement) {
    if (
      this.state.selectedSpeakerId &&
      "setSinkId" in HTMLMediaElement.prototype
    ) {
      try {
        await audioElement.setSinkId(this.state.selectedSpeakerId);
      } catch (err) {
        console.warn("Could not set audio output device:", err);
      }
    }
  }

  // ==================== END AUDIO DEVICE MANAGEMENT ====================

  // Play subtle approval sound when teacher approves student mic
  playApprovalSound() {
    try {
      const audioContext = new (
        window.AudioContext || window.webkitAudioContext
      )();
      const oscillator = audioContext.createOscillator();
      const gainNode = audioContext.createGain();

      oscillator.connect(gainNode);
      gainNode.connect(audioContext.destination);

      // Pleasant two-tone chime
      oscillator.frequency.setValueAtTime(880, audioContext.currentTime); // A5
      oscillator.frequency.setValueAtTime(1100, audioContext.currentTime + 0.1); // C#6

      gainNode.gain.setValueAtTime(0.15, audioContext.currentTime);
      gainNode.gain.exponentialRampToValueAtTime(
        0.01,
        audioContext.currentTime + 0.3,
      );

      oscillator.start(audioContext.currentTime);
      oscillator.stop(audioContext.currentTime + 0.3);
    } catch (err) {
      console.warn("Could not play approval sound", err);
    }
  }

  showToast(msg, type = "info") {
    const container = document.getElementById("toast-container");
    const toast = document.createElement("div");
    const colors = {
      info: "bg-gray-800 text-white",
      success: "bg-green-600 text-white",
      error: "bg-red-500 text-white",
    };
    toast.className = `${colors[type]} px-4 py-2 rounded-lg shadow-xl text-sm font-semibold transform transition-all duration-300 translate-y-[-20px] opacity-0 flex items-center gap-2`;
    toast.innerHTML =
      type === "success"
        ? `<i class="fa-solid fa-check-circle"></i> ${msg}`
        : msg;
    container.appendChild(toast);
    requestAnimationFrame(() =>
      toast.classList.remove("translate-y-[-20px]", "opacity-0"),
    );
    setTimeout(() => {
      toast.classList.add("opacity-0", "translate-y-[-10px]");
      setTimeout(() => toast.remove(), 300);
    }, 3000);
  }

  startSession() {
    this.initTeacher();
    this.switchView("view-teacher");
  }

  async logout() {
    if (this.state.isMicActive) await this.toggleMic();
    if (this.student.recording || this.student.approved)
      await this.stopStudentCapture(false, false);
    if (this.state.role === "student" && this.state.room && this.state.name) {
      await this.cleanupStudentRoomArtifacts();
    }
    if (this.state.role === "teacher" && this.state.room) {
      await this.cleanupRoomOnTeacherLogout();
    }
    this.clearState();
    globalThis.location.href = "auth.html";
  }

  async cleanupRoomOnTeacherLogout() {
    const room = this.state.room;
    if (!room) return;
    try {
      await set(ref(this.db, `chats/${room}/meta/closedAt`), Date.now());
      await set(
        ref(this.db, `chats/${room}/meta/closedBy`),
        this.state.name || "teacher",
      );
    } catch (err) {
      console.warn("Failed to clear room on teacher logout", err);
    }
  }

  async cleanupStudentRoomArtifacts(targetName = this.state.name) {
    const room = this.state.room;
    const name = targetName;
    if (!room || !name) return;

    try {
      await remove(ref(this.db, `chats/${room}/students/${name}`));
    } catch (err) {
      console.warn("Failed to remove student on logout", err);
    }

    const collections = [
      "requests",
      "handRaises",
      "approvedSpeakers",
      "approvedChat",
      "approvedAccess",
      `revokedSpeakers/${name}`,
      `revokedChat/${name}`,
    ];

    await Promise.all(
      collections.map(async (path) => {
        try {
          if (path.includes("/")) {
            await remove(ref(this.db, `chats/${room}/${path}`));
            return;
          }
          const snap = await get(ref(this.db, `chats/${room}/${path}`));
          if (!snap.exists()) return;
          const removals = [];
          snap.forEach((child) => {
            const val = child.val();
            const actor = val?.senderName || val?.speakerName || val?.name;
            if (actor === name) {
              removals.push(
                remove(ref(this.db, `chats/${room}/${path}/${child.key}`)),
              );
            }
          });
          await Promise.all(removals);
        } catch (err) {
          console.warn(`Failed to clean ${path} for student`, err);
        }
      }),
    );
  }

  updateStudentMicButton() {
    const btnIds = ["mic-btn-student", "mic-btn-student-sticky"];
    
    btnIds.forEach(id => {
      const btn = document.getElementById(id);
      if (!btn) return;
      
      const icon = btn.querySelector("i");
      const label = btn.querySelector("span");

      btn.disabled = false;
      btn.classList.remove(
        "bg-[#0ea5e9]",
        "hover:bg-[#0284c7]",
        "bg-amber-500",
        "hover:bg-amber-600",
        "bg-green-500",
        "hover:bg-green-600",
        "mic-active-ring-green",
        "opacity-70",
        "cursor-not-allowed",
        "opacity-50",
        "text-gray-300",
        "text-gray-600"
      );

      if (this.state.role !== "student") {
        if (icon) icon.className = "fa-solid fa-microphone-lines" + (id.includes("-sticky") ? " text-xl" : "");
        if (label) label.textContent = id.includes("-sticky") ? "Mic" : "Request Mic";
        btn.classList.add("text-gray-600");
        return;
      }

      if (this.student.recording) {
        btn.classList.add(
          "bg-green-500",
          "hover:bg-green-600",
          "mic-active-ring-green",
          "text-white"
        );
        if (icon) icon.className = "fa-solid fa-microphone" + (id.includes("-sticky") ? " text-xl" : "");
        if (label) label.textContent = id.includes("-sticky") ? "Voice" : "Release to Send";
      } else if (this.student.approved) {
        btn.classList.add(
          "bg-green-500",
          "hover:bg-green-600",
          "mic-active-ring-green",
          "text-white"
        );
        if (icon) icon.className = "fa-solid fa-microphone" + (id.includes("-sticky") ? " text-xl" : "");
        if (label) label.textContent = id.includes("-sticky") ? "Talk" : "Hold to Talk";
      } else if (this.student.requestPending) {
        btn.classList.add(
          "bg-amber-500",
          "hover:bg-amber-600",
          "opacity-70",
          "cursor-not-allowed",
          "text-white"
        );
        btn.disabled = true;
        if (icon) icon.className = "fa-solid fa-hourglass-half" + (id.includes("-sticky") ? " text-xl" : "");
        if (label) label.textContent = id.includes("-sticky") ? "..." : "Requested";
      } else {
        btn.classList.add("bg-[#0ea5e9]", "hover:bg-[#0284c7]", "text-white");
        if (icon) icon.className = "fa-solid fa-microphone-lines" + (id.includes("-sticky") ? " text-xl" : "");
        if (label) label.textContent = id.includes("-sticky") ? "Wait" : "Raise Hand";
      }
    });
  }

  updateChatControls() {
    const raiseBtn = document.getElementById("raise-hand-btn");
    const chatBtn = document.getElementById("chat-btn-student");
    if (!raiseBtn || !chatBtn) return;

    raiseBtn.disabled = false;
    chatBtn.disabled = false;
    raiseBtn.classList.remove(
      "bg-amber-500",
      "hover:bg-amber-600",
      "opacity-70",
      "cursor-not-allowed",
    );
    chatBtn.classList.remove(
      "bg-blue-500",
      "hover:bg-blue-600",
      "text-white",
      "opacity-60",
      "cursor-not-allowed",
    );

    if (this.state.role !== "student") {
      chatBtn.disabled = true;
      chatBtn.classList.add("opacity-60", "cursor-not-allowed");
      return;
    }

    if (this.student.chatApproved) {
      chatBtn.classList.add("bg-blue-500", "hover:bg-blue-600", "text-white");
    } else {
      chatBtn.disabled = true;
      chatBtn.classList.add("opacity-60", "cursor-not-allowed");
    }

    if (this.student.requestPending) {
      raiseBtn.disabled = true;
      raiseBtn.classList.add(
        "bg-amber-500",
        "hover:bg-amber-600",
        "opacity-70",
        "cursor-not-allowed",
      );
    }
  }

  async handleStudentMicAction() {
    if (this.state.role !== "student" || !this.state.room) return;
    if (this.student.recording) {
      await this.stopStudentCapture(true);
    } else if (this.student.approved) {
      await this.startStudentCapture();
    } else if (!this.student.requestPending) {
      await this.sendRaiseHandRequest();
    }
  }

  async sendStudentMicRequest() {
    await this.sendRaiseHandRequest();
  }

  async sendRaiseHandRequest() {
    if (
      this.state.role !== "student" ||
      !this.state.room ||
      this.student.requestPending ||
      (this.student.chatApproved && this.student.approved)
    )
      return;
    try {
      this.student.requestPending = true;
      this.student.chatRequestPending = true;
      this.updateChatControls();
      this.updateStudentMicButton();
      await push(ref(this.db, `chats/${this.state.room}/handRaises`), {
        senderName: this.state.name,
        senderId: this.state.name,
        lang: this.state.lang,
        timestamp: Date.now(),
      });
      this.showToast("Request sent", "success");
    } catch (e) {
      this.student.requestPending = false;
      this.student.chatRequestPending = false;
      this.updateChatControls();
      this.updateStudentMicButton();
      this.showToast("Failed to raise hand: " + e.message, "error");
    }
  }

  listenForStudentApproval() {
    const handleApproval = async (snap, path) => {
      if (!snap.val()) return;
      console.log(`[${path}] update:`, snap.val());

      if (this.state.role !== "student") return;

      // Enable student UI controls (mic/chat buttons)
      if (typeof this.enableStudentControls === "function") {
        this.enableStudentControls();
      }

      const a = snap.val();
      if (a && (a.speakerName || a.name) === this.state.name) {
        this.student.approved = true;
        this.student.chatApproved = true;
        this.student.requestPending = false;
        this.student.chatRequestPending = false;
        this.student.approvalKey = snap.key;
        this.updateStudentMicButton();
        this.updateChatControls();
        this.playApprovalSound();
        this.showToast("Approved! You can chat or talk.", "success");
        try {
          await remove(ref(this.db, `${path}/${snap.key}`));
        } catch (err) {
          console.warn("Failed to remove approved access", err);
        }
      }
    };

    onChildAdded(
      ref(this.db, `chats/${this.state.room}/approvedAccess`),
      (snap) => handleApproval(snap, `chats/${this.state.room}/approvedAccess`),
    );
    onChildAdded(
      ref(this.db, `chats/${this.state.room}/approvedChat`),
      (snap) => handleApproval(snap, `chats/${this.state.room}/approvedChat`),
    );
    onChildAdded(
      ref(this.db, `chats/${this.state.room}/approvedSpeakers`),
      (snap) =>
        handleApproval(snap, `chats/${this.state.room}/approvedSpeakers`),
    );
    onChildAdded(
      ref(
        this.db,
        `chats/${this.state.room}/revokedSpeakers/${this.state.name}`,
      ),
      async () => {
        if (this.state.role !== "student") return;
        if (this.student.recording || this.student.approved) {
          await this.stopStudentCapture(false, false);
          this.showToast("Teacher stopped your microphone", "info");
        } else if (this.student.requestPending) {
          this.student.requestPending = false;
          this.updateStudentMicButton();
          this.showToast("Teacher cancelled your mic request", "info");
        }
        try {
          await remove(
            ref(
              this.db,
              `chats/${this.state.room}/revokedSpeakers/${this.state.name}`,
            ),
          );
        } catch (err) {
          console.warn("Failed to remove revoked speaker", err);
        }
      },
    );
  }

  listenForChatApproval() {
    onChildAdded(
      ref(this.db, `chats/${this.state.room}/revokedChat/${this.state.name}`),
      async () => {
        if (this.state.role !== "student") return;
        this.student.chatApproved = false;
        this.student.chatRequestPending = false;
        this.updateChatControls();
        this.showToast("Teacher closed your chat access", "info");
        try {
          await remove(
            ref(
              this.db,
              `chats/${this.state.room}/revokedChat/${this.state.name}`,
            ),
          );
        } catch (err) {
          console.warn("Failed to remove revoked chat", err);
        }
      },
    );
  }

  openChatModal() {
    if (this.state.role === "student" && this.student.chatApproved)
      this.toggleModal("chat");
    else this.showToast("Raise your hand to chat", "info");
  }

  async sendStudentChat() {
    const val = document.getElementById("chat-input")?.value?.trim();
    if (!val || !this.student.chatApproved) return;
    try {
      let teacherLang = null;
      const metaSnap = await get(ref(this.db, `chats/${this.state.room}/meta`));
      if (metaSnap.exists()) teacherLang = metaSnap.val()?.teacherLang;

      let textForTeacher = teacherLang
        ? await this.translateText(val, this.state.lang, teacherLang)
        : null;

      await push(ref(this.db, `chats/${this.state.room}/studentChats`), {
        senderName: this.state.name,
        senderId: this.state.name,
        lang: this.state.lang,
        text: val,
        teacherLang,
        textForTeacher,
        timestamp: Date.now(),
      });
      document.getElementById("chat-input").value = "";
      this.toggleModal("chat");
      this.showToast("Chat sent", "success");
    } catch (e) {
      this.showToast("Failed to send chat: " + e.message, "error");
    }
  }

  async startStudentCapture() {
    if (this.student.recording) return;
    try {
      this.student.finalParts = [];
      this.student.lastInterim = "";
      this.student.vadTimeout = null;
      this.student.mediaStream = await navigator.mediaDevices.getUserMedia(
        this.audioConstraints,
      );

      if ("wakeLock" in navigator) {
        try {
          this.wakeLock = await navigator.wakeLock.request("screen");
        } catch (err) {
          console.warn("Wake lock request failed", err);
        }
      }

      // Use Deepgram for STT with VAD
      this.student.dgClient = createClient(CREDENTIALS.DEEPGRAM);
      this.student.dgSocket = this.student.dgClient.listen.live({
        model: "nova-3",
        language: this.resolveDeepgramLang(this.state.lang),
        smart_format: true,
        interim_results: true,
        endpointing: 500,
        utterance_end_ms: 3000, // 3 second pause detection
        vad_events: true,
        punctuate: true,
      });

      this.student.dgSocket.on(LiveTranscriptionEvents.Open, () => {
        this.student.mediaRecorder = new MediaRecorder(
          this.student.mediaStream,
          {
            mimeType: "audio/webm",
          },
        );
        this.student.mediaRecorder.ondataavailable = (e) => {
          if (e.data.size > 0 && this.student.dgSocket?.getReadyState() === 1) {
            this.student.dgSocket.send(e.data);
          }
        };
        this.student.mediaRecorder.start(150);
      });

      this.student.dgSocket.on(LiveTranscriptionEvents.Transcript, (data) => {
        const transcript = data.channel.alternatives[0].transcript;
        if (transcript) {
          // Clear any existing VAD timeout
          if (this.student.vadTimeout) {
            clearTimeout(this.student.vadTimeout);
            this.student.vadTimeout = null;
          }

          if (data.is_final) {
            const normalized = transcript
              .replaceAll(/\b(oké|oke|ok|okay)\.\s*/gi, "$1 ")
              .trim();
            const cleaned = this.formatTranscriptForDisplay(normalized);
            this.student.finalParts.push(cleaned);

            // PTT: No auto-submit timer here.
          } else {
            this.student.lastInterim = transcript;
          }
        }
      });

      // PTT: No auto-submit on UtteranceEnd.
      this.student.dgSocket.on(LiveTranscriptionEvents.UtteranceEnd, () => {});

      this.student.dgSocket.on(LiveTranscriptionEvents.Error, (err) => {
        console.error("Deepgram student error:", err);
        this.showToast("Speech service error", "error");
        if (this.student.recording) this.stopStudentCapture(false, true);
      });

      this.student.recording = true;
      this.updateStudentMicButton();
      this.showToast("Recording... (release to send)", "info");
    } catch (e) {
      await this.stopStudentCapture(false, true);
      this.showToast("Student mic error: " + (e?.message || e), "error");
    }
  }

  async stopStudentCapture(submit = true, keepApproved = true) {
    // Clear VAD timeout
    if (this.student.vadTimeout) {
      clearTimeout(this.student.vadTimeout);
      this.student.vadTimeout = null;
    }

    // Stop Deepgram socket
    if (this.student.dgSocket) {
      try {
        this.student.dgSocket.finish();
      } catch (err) {
        console.warn("Stop Deepgram failed", err);
      }
    }

    const recorder = this.student.mediaRecorder;
    if (recorder && recorder.state !== "inactive") {
      await new Promise((r) => {
        recorder.onstop = r;
        recorder.stop();
      });
    }
    if (this.student.mediaStream)
      this.student.mediaStream.getTracks().forEach((t) => t.stop());
    if (this.wakeLock) {
      try {
        await this.wakeLock.release();
      } catch (err) {
        console.warn("Wake lock release failed", err);
      }
    }
    this.wakeLock = null;

    const finalText = (
      this.student.finalParts.join(" ").trim() ||
      this.student.lastInterim.trim()
    ).trim();

    this.student.dgClient =
      this.student.dgSocket =
      this.student.mediaRecorder =
      this.student.mediaStream =
        null;
    this.student.finalParts = [];
    this.student.lastInterim = "";
    this.student.suspendRecognition = false;
    this.student.wasRecordingBeforeTTS = false;

    if (submit && finalText) {
      try {
        let teacherLang = null;
        const metaSnap = await get(
          ref(this.db, `chats/${this.state.room}/meta`),
        );
        if (metaSnap.exists()) teacherLang = metaSnap.val()?.teacherLang;

        const textForTeacher = teacherLang
          ? await this.translateText(finalText, this.state.lang, teacherLang)
          : null;

        // Send only translation to teacher (no audio file)
        await push(ref(this.db, `chats/${this.state.room}/studentResponses`), {
          senderName: this.state.name,
          senderId: this.state.name,
          lang: this.state.lang,
          text: finalText,
          teacherLang,
          textForTeacher,
          timestamp: Date.now(),
        });
        this.showToast("Sent to teacher", "success");
      } catch (e) {
        this.showToast("Failed to submit: " + e.message, "error");
      }
    } else if (submit) this.showToast("No speech detected", "error");

    this.student.recording = false;
    this.student.requestPending = false;
    if (!keepApproved) this.student.approved = false;
    this.student.approvalKey = null;
    this.updateStudentMicButton();
  }

  async blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onerror = () => reject(r.error);
      r.onloadend = () => {
        const s = typeof r.result === "string" ? r.result : "";
        const idx = s.indexOf(",");
        resolve(idx >= 0 ? s.slice(idx + 1) : s);
      };
      r.readAsDataURL(blob);
    });
  }

  initStudent() {
    // Update name displays
    const nameEls = ["student-name-display", "student-name-display-header", "student-name-display-mobile"];
    nameEls.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.innerText = this.state.name;
    });

    // Update room code displays
    const roomCodeEls = [
        "student-room-code", 
        "student-room-code-header", 
        "student-room-code-mobile"
    ];
    roomCodeEls.forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        if (id === "student-room-code-mobile") el.innerText = this.state.room;
        else el.innerText = this.state.room;
      }
    });

    // Update language badges
    const langEls = ["student-lang-badge", "student-lang-badge-header", "student-lang-badge-mobile"];
    langEls.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.innerText = (this.state.lang || "EN").toUpperCase();
    });

    this.updateStudentMicButton();
    this.updateChatControls();
    this.listenForStudentApproval();
    this.listenForChatApproval();
    this.setupStudentPushToTalk();
    this.registerStudent();

    onChildAdded(
      ref(this.db, `chats/${this.state.room}/messages`),
      async (snap) => {
        if (this.state.role !== "student") return;
        const msg = snap.val();
        if (msg) {
          const translated = await this.translateText(
            msg.text,
            msg.lang,
            this.state.lang,
          );
          this.renderMessageBubble(translated, msg.text, msg.senderName);
          if (this.state.isTTSActive && msg.senderId !== this.state.name) {
            this.queueAudio(translated, msg.gender || "Female");
          }
        }
      },
    );

    onChildRemoved(
      ref(this.db, `chats/${this.state.room}/students`),
      (snap) => {
        if (this.state.role !== "student") return;
        const student = snap.val();
        const name = student?.name || snap.key;
        if (!name || name === this.state.name) return;
        this.showToast(`${name} left the room`, "info");
      },
    );

    onValue(ref(this.db, `chats/${this.state.room}/meta`), (snap) => {
      if (this.state.role !== "student") return;
      if (!snap.exists()) return;
      const meta = snap.val();
      if (meta?.closedAt) this.handleRoomClosed();
    });

    onValue(
      ref(this.db, `chats/${this.state.room}/kicked/${this.state.name}`),
      (snap) => {
        if (this.state.role !== "student") return;
        if (!snap.exists()) return;
        this.handleKicked();
      },
    );

    onValue(ref(this.db, `chats/${this.state.room}`), (snap) => {
      if (this.state.role !== "student") return;
      if (!snap.exists()) this.handleRoomClosed();
    });
  }

  handleRoomClosed() {
    this.showToast("Room closed by teacher", "info");
    setTimeout(() => {
      this.clearState();
      globalThis.location.href = "auth.html";
    }, 800);
  }

  setupStudentPushToTalk() {
    if (this.student.pushToTalkBound) return;
    const btnIds = ["mic-btn-student", "mic-btn-student-sticky"];

    const start = async (e) => {
      if (this.state.role !== "student" || !this.state.room) return;
      e.preventDefault();
      if (!this.student.approved) {
        if (!this.student.requestPending) await this.sendRaiseHandRequest();
        return;
      }
      if (!this.student.recording) await this.startStudentCapture();
    };

    const end = async (e) => {
      if (this.state.role !== "student" || !this.state.room) return;
      e.preventDefault();
      if (this.student.recording) await this.stopStudentCapture(true, true);
    };

    btnIds.forEach((id) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      btn.addEventListener("pointerdown", start);
      btn.addEventListener("pointerup", end);
      btn.addEventListener("pointerleave", end);
      btn.addEventListener("pointercancel", end);
      btn.addEventListener("contextmenu", (e) => e.preventDefault());
    });

    this.student.pushToTalkBound = true;
  }

  handleKicked() {
    if (this.student.recording || this.student.approved) {
      this.stopStudentCapture(false, false);
    }
    this.showToast("You were removed by the teacher", "error");
    setTimeout(() => {
      this.clearState();
      globalThis.location.href = "auth.html";
    }, 800);
  }

  toggleTTS() {
    this.state.isTTSActive = !this.state.isTTSActive;
    const updateUI = (id, iconClass) => {
      const btn = document.getElementById(id);
      const icon = btn?.querySelector("i");
      if (btn && icon) {
        icon.className = `fa-solid ${this.state.isTTSActive ? "fa-volume-high" : "fa-volume-xmark"}`;
        btn.classList.toggle("text-blue-500", this.state.isTTSActive);
      }
    };
    updateUI("tts-btn");
    updateUI("tts-btn-mobile");
    updateUI("teacher-tts-btn");
    // Sticky Nav IDs
    updateUI("tts-btn-mobile-sticky");
    updateUI("teacher-tts-btn-sticky");
    if (this.state.isTTSActive) {
      this.processAudioQueue();
      this.showToast("Voice Output Enabled", "success");
    } else this.showToast("Voice Output Muted", "info");
  }

  async registerStudent() {
    if (this.state.role !== "student") return;
    const langInfo = LANGUAGES.find((l) => l.code === this.state.lang);
    const studentRef = ref(
      this.db,
      `chats/${this.state.room}/students/${this.state.name}`,
    );
    await set(studentRef, {
      name: this.state.name,
      lang: this.state.lang,
      langName: langInfo?.name || this.state.lang,
      joinedAt: Date.now(),
    });
    try {
      onDisconnect(studentRef).remove();
    } catch (err) {
      console.warn("Failed to set onDisconnect for student", err);
    }
  }

  pauseStudentCaptureForTTS() {
    if (!this.student?.recording) return;
    this.student.wasRecordingBeforeTTS = true;
    if (this.student.recognition && !this.student.suspendRecognition) {
      this.student.suspendRecognition = true;
      try {
        this.student.recognition.stop();
      } catch (err) {
        console.warn("Pause recognition failed", err);
      }
    }
    if (this.student.mediaRecorder?.state === "recording") {
      try {
        this.student.mediaRecorder.pause();
      } catch (err) {
        console.warn("Pause recorder failed", err);
      }
    }
  }

  resumeStudentCaptureAfterTTS() {
    if (!this.student?.wasRecordingBeforeTTS) return;
    this.student.wasRecordingBeforeTTS = false;
    if (this.student.mediaRecorder?.state === "paused") {
      try {
        this.student.mediaRecorder.resume();
      } catch (err) {
        console.warn("Resume recorder failed", err);
      }
    }
    if (this.student.recognition) {
      this.student.suspendRecognition = false;
      try {
        this.student.recognition.start();
      } catch (err) {
        console.warn("Resume recognition failed", err);
      }
    }
  }

  queueAudio(text, gender) {
    this.state.audioQueue.push({ id: ++this.state.audioSeq, text, gender });
    if (this.state.isTTSActive) {
      this.prefetchNextAudio();
      this.processAudioQueue();
    }
  }

  extractInworldAudioContent(rawText) {
    const trimmed = String(rawText || "").trim();
    if (!trimmed) return "";

    const streamedChunks = [];
    const lines = trimmed
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    for (const line of lines) {
      const payload = line.startsWith("data:") ? line.slice(5).trim() : line;
      if (!payload || payload === "[DONE]") continue;

      try {
        const parsed = JSON.parse(payload);
        const chunk = parsed?.result?.audioContent || parsed?.audioContent || "";
        if (chunk) streamedChunks.push(chunk);
      } catch {
        // Ignore non-JSON stream lines and try fallback parsing below.
      }
    }

    if (streamedChunks.length) return streamedChunks.join("");

    try {
      const parsed = JSON.parse(trimmed);
      return parsed?.result?.audioContent || parsed?.audioContent || "";
    } catch {
      // Fallback to regex extraction for mixed or malformed payloads.
    }

    const matches = [...trimmed.matchAll(/"audioContent"\s*:\s*"([^"]+)"/g)];
    if (!matches.length) return "";
    return matches.map((match) => match[1]).join("");
  }

  base64ToAudioBlob(base64Audio, mimeType = "audio/mpeg") {
    const normalized = String(base64Audio || "")
      .replace(/\\\//g, "/")
      .replace(/\s+/g, "");
    const binary = atob(normalized);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mimeType });
  }

  async fetchTTSBlobUrl(item) {
    const lang = this.state.lang;
    const baseLang = lang.split("-")[0];
    const voiceId =
      INWORLD_VOICES_ALL[lang] ||
      INWORLD_VOICES_ALL[baseLang] ||
      INWORLD_DEFAULT_VOICE;
    const res = await fetch("https://api.inworld.ai/tts/v1/voice:stream", {
      method: "POST",
      headers: {
        Authorization: `Basic ${CREDENTIALS.INWORLD_BASIC_AUTH}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text: this.formatTextForTTS(item.text),
        voice_id: voiceId,
        audio_config: {
          audio_encoding: "MP3",
          speaking_rate: 1,
        },
        temperature: 1.1,
        model_id: CREDENTIALS.INWORLD_MODEL_ID,
      }),
    });
    if (!res.ok) {
      const errBody = (await res.text().catch(() => "")).slice(0, 300);
      throw new Error(`TTS request failed (${res.status}) ${errBody}`.trim());
    }

    const responseText = await res.text();
    const audioContent = this.extractInworldAudioContent(responseText);
    if (!audioContent) throw new Error("TTS response missing audioContent");

    const audioBlob = this.base64ToAudioBlob(audioContent, "audio/mpeg");
    return URL.createObjectURL(audioBlob);
  }

  prefetchNextAudio() {
    if (this.state.audioPrefetch || this.state.audioPrefetchPromise) return;
    const nextItem = this.state.audioQueue[0];
    if (!nextItem) return;
    this.state.audioPrefetchPromise = this.fetchTTSBlobUrl(nextItem)
      .then((url) => {
        this.state.audioPrefetch = { id: nextItem.id, url };
        this.prepareNextAudio();
      })
      .catch(() => {
        console.error("TTS Prefetch Error");
      })
      .finally(() => {
        this.state.audioPrefetchPromise = null;
      });
  }

  prepareNextAudio() {
    if (this.state.preparedAudio || !this.state.audioPrefetch) return;
    const { id, url } = this.state.audioPrefetch;
    const audio = new Audio(url);
    audio.preload = "auto";
    this.setAudioOutputDevice(audio);
    this.state.preparedAudio = { id, url, audio };
  }

  async processAudioQueue() {
    if (this.state.isAudioPlaying || this.state.audioQueue.length === 0) return;
    this.state.isAudioPlaying = true;
    const item = this.state.audioQueue.shift();
    try {
      this.pauseStudentCaptureForTTS();
      let url = null;
      let audio = null;

      // Use prepared audio if available and matches
      if (this.state.preparedAudio && this.state.preparedAudio.id === item.id) {
        url = this.state.preparedAudio.url;
        audio = this.state.preparedAudio.audio;
        this.state.preparedAudio = null;
        this.state.audioPrefetch = null;
      } else if (
        this.state.audioPrefetch &&
        this.state.audioPrefetch.id === item.id
      ) {
        url = this.state.audioPrefetch.url;
        this.state.audioPrefetch = null;
        this.state.preparedAudio = null;
        audio = new Audio(url);
        this.setAudioOutputDevice(audio);
      } else {
        url = await this.fetchTTSBlobUrl(item);
        audio = new Audio(url);
        this.setAudioOutputDevice(audio);
      }

      this.updateHeaderVisualizer(true);

      // Start prefetching and preparing next audio immediately
      this.prefetchNextAudio();

      audio.onended = () => {
        URL.revokeObjectURL(url);
        this.updateHeaderVisualizer(false);
        this.state.isAudioPlaying = false;
        this.state.audioGateUntil = Date.now() + 300;
        this.resumeStudentCaptureAfterTTS();
        this.processAudioQueue();
      };
      audio.onerror = () => {
        URL.revokeObjectURL(url);
        this.updateHeaderVisualizer(false);
        this.state.isAudioPlaying = false;
        this.state.audioGateUntil = Date.now() + 300;
        this.resumeStudentCaptureAfterTTS();
        this.processAudioQueue();
      };
      audio.play();
    } catch (e) {
      console.error("TTS Error");
      this.updateHeaderVisualizer(false);
      this.state.isAudioPlaying = false;
      this.resumeStudentCaptureAfterTTS();
      this.prefetchNextAudio();
      this.processAudioQueue();
    }
  }

  updateHeaderVisualizer(active) {
    const vGroups = document.querySelectorAll(".header-visualizer, .header-visualizer-desktop");
    vGroups.forEach((vg) => {
      vg.style.opacity = active ? "1" : "0";
      vg.querySelectorAll(".v-bar, .v-bar-mini").forEach((b) => {
        if (active) b.classList.add("animating");
        else b.classList.remove("animating");
      });
    });
  }

  renderMessageBubble(text, original, sender) {
    const stream = document.getElementById("student-stream");
    if (!stream) return;
    const bubble = document.createElement("div");
    bubble.className =
      "message-bubble bg-white p-4 rounded-2xl rounded-tl-none border border-gray-100 mb-4 animate-slide-up max-w-[90%]";
    bubble.innerHTML = `<p class="text-[10px] text-gray-400 font-bold uppercase mb-1">${sender}</p><p class="text-lg font-medium text-gray-800 leading-snug">${text}</p><div class="border-t border-gray-100 mt-2 pt-1"><p class="text-xs text-gray-400 italic truncate">${original}</p></div>`;
    stream.appendChild(bubble);
    stream.scrollTop = stream.scrollHeight;
  }

  async initTeacher() {
    document.getElementById("teacher-code-display").innerText = this.state.room;
    await set(ref(this.db, `chats/${this.state.room}/meta`), {
      teacherLang: this.state.lang,
      teacherName: this.state.name,
      updatedAt: Date.now(),
    });

    if (!this.state.isTTSActive) this.toggleTTS();

    const addCard = async (snap, type) => {
      if (this.state.role !== "teacher") return;
      const val = snap.val();
      if (!val) return;
      if (type === "question") {
        const trans = await this.translateText(
          val.text,
          val.lang,
          this.state.lang,
        );
        this.renderQuestionCard({
          kind: "question",
          sender: val.senderName,
          text: trans,
          original: val.text,
        });
        if (this.state.isTTSActive) this.queueAudio(trans, "Female");
      } else if (type === "hand") this.renderHandRaiseCard(snap.key, val);
      else if (type === "response") {
        const teacherText =
          val.textForTeacher ||
          (await this.translateText(val.text, val.lang, this.state.lang));
        this.renderStudentSpeechCard({
          sender: val.senderName,
          text: teacherText,
          original: val.text,
          audioBase64: val.audioBase64,
          audioMimeType: val.audioMimeType,
        });
        if (this.state.isTTSActive) this.queueAudio(teacherText, "Female");
      } else if (type === "chat") {
        const teacherText =
          val.textForTeacher ||
          (await this.translateText(val.text, val.lang, this.state.lang));
        this.renderStudentChatCard({
          sender: val.senderName,
          text: teacherText,
          original: val.text,
        });
        if (this.state.isTTSActive) this.queueAudio(teacherText, "Female");
      }
      this.incrementQuestionCount();
    };

    onChildAdded(ref(this.db, `chats/${this.state.room}/questions`), (s) =>
      addCard(s, "question"),
    );
    onChildAdded(ref(this.db, `chats/${this.state.room}/handRaises`), (s) =>
      addCard(s, "hand"),
    );
    onChildAdded(
      ref(this.db, `chats/${this.state.room}/studentResponses`),
      (s) => addCard(s, "response"),
    );
    onChildAdded(ref(this.db, `chats/${this.state.room}/studentChats`), (s) =>
      addCard(s, "chat"),
    );
    onChildAdded(ref(this.db, `chats/${this.state.room}/students`), (s) => {
      this.renderStudentListItem(s.val());
      this.updateStudentCount();
    });
    onChildRemoved(ref(this.db, `chats/${this.state.room}/students`), (s) => {
      const student = s.val();
      const name = student?.name || s.key;
      this.removeStudentListItem(name);
      this.addStatusNotification("👋", name, "left the room");
      this.updateStudentCount();
    });
    onChildAdded(ref(this.db, `chats/${this.state.room}/reactions`), (s) =>
      this.addNotification(
        s.val().emoji,
        s.val().senderName,
        s.val().timestamp,
      ),
    );
  }

  switchTeacherTab(tab) {
    const qBtn = document.getElementById("tab-questions-btn"),
      sBtn = document.getElementById("tab-students-btn");
    const qCont = document.getElementById("tab-questions-content"),
      sCont = document.getElementById("tab-students-content");
    if (tab === "questions") {
      qBtn.classList.add("bg-blue-100", "text-blue-700");
      qBtn.classList.remove("text-gray-500");
      sBtn.classList.remove("bg-blue-100", "text-blue-700");
      sBtn.classList.add("text-gray-500");
      qCont.classList.remove("hidden");
      sCont.classList.add("hidden");
    } else {
      sBtn.classList.add("bg-blue-100", "text-blue-700");
      sBtn.classList.remove("text-gray-500");
      qBtn.classList.remove("bg-blue-100", "text-blue-700");
      qBtn.classList.add("text-gray-500");
      sCont.classList.remove("hidden");
      qCont.classList.add("hidden");
    }
  }

  addNotification(emoji, senderName) {
    const list = document.getElementById("notifications-list");
    if (!list) return;
    document.getElementById("notifications-empty")?.remove();
    const item = document.createElement("div");
    item.className =
      "bg-gray-50 border border-gray-100 p-3 rounded-xl flex items-center gap-3 animate-slide-up";
    item.innerHTML = `<span class="text-2xl">${emoji}</span><div class="flex-1"><p class="text-sm font-semibold text-gray-800">${senderName}</p><p class="text-[10px] text-gray-400">Sent a reaction</p></div>`;
    list.prepend(item);
    this.updateNotifBadge();
    this.showToast(`${emoji} from ${senderName}`, "info");
  }

  addStatusNotification(emoji, name, message) {
    const list = document.getElementById("notifications-list");
    if (!list) return;
    document.getElementById("notifications-empty")?.remove();
    const item = document.createElement("div");
    item.className =
      "bg-gray-50 border border-gray-100 p-3 rounded-xl flex items-center gap-3 animate-slide-up";
    item.innerHTML = `<span class="text-2xl">${emoji}</span><div class="flex-1"><p class="text-sm font-semibold text-gray-800">${name}</p><p class="text-[10px] text-gray-400">${message}</p></div>`;
    list.prepend(item);
    this.updateNotifBadge();
    this.showToast(`${name} ${message}`, "info");
  }

  updateNotifBadge() {
    const badges = document.querySelectorAll(".notif-badge");
    const count = document
      .getElementById("notifications-list")
      .querySelectorAll(".animate-slide-up").length;
    badges.forEach((badge) => {
      if (count > 0) {
        badge.textContent = count > 99 ? "99+" : count;
        badge.classList.remove("hidden");
      } else {
        badge.classList.add("hidden");
      }
    });
  }

  clearNotifications() {
    document.getElementById("notifications-list").innerHTML =
      `<div id="notifications-empty" class="text-center py-10 opacity-40"><i class="fa-regular fa-bell-slash text-2xl mb-2 text-gray-400"></i><p class="text-xs text-gray-500">No notifications yet</p></div>`;
    document.querySelectorAll(".notif-badge").forEach((b) => b.classList.add("hidden"));
    this.toggleModal("notifications");
  }

  updateStudentCount() {
    document.getElementById("student-count").innerText =
      document.getElementById("students-list").children.length;
  }

  renderStudentListItem(student) {
    const list = document.getElementById("students-list");
    if (!list || document.getElementById(`student-item-${student.name}`))
      return;
    document.getElementById("students-empty")?.remove();
    const flag = LANGUAGES.find((l) => l.code === student.lang)?.flag || "";
    const card = document.createElement("div");
    card.id = `student-item-${student.name}`;
    card.className =
      "bg-white border border-gray-100 p-3 rounded-xl shadow-sm flex items-center justify-between gap-3";
    card.innerHTML = `<div class="flex items-center gap-3"><div class="w-10 h-10 rounded-full bg-gradient-to-br from-blue-500 to-purple-500 flex items-center justify-center text-white font-bold text-sm">${student.name[0].toUpperCase()}</div><div><p class="text-sm font-semibold text-gray-800">${student.name}</p><p class="text-[11px] text-gray-500">${flag} ${student.langName || student.lang}</p></div></div><div class="flex items-center gap-2"><button onclick="App.revokeMic('${student.name}')" class="w-8 h-8 rounded-lg bg-red-50 text-red-600 flex items-center justify-center hover:bg-red-100" title="Revoke mic"><i class="fa-solid fa-microphone-slash text-[10px]"></i></button><button onclick="App.revokeChat('${student.name}')" class="w-8 h-8 rounded-lg bg-gray-50 text-gray-600 flex items-center justify-center hover:bg-gray-100" title="Revoke chat"><i class="fa-solid fa-comment-slash text-[10px]"></i></button><button onclick="App.kickStudent('${student.name}')" class="w-8 h-8 rounded-lg bg-rose-50 text-rose-600 flex items-center justify-center hover:bg-rose-100" title="Remove student"><i class="fa-solid fa-user-xmark text-[10px]"></i></button></div>`;
    list.appendChild(card);
  }

  removeStudentListItem(name) {
    if (!name) return;
    const item = document.getElementById(`student-item-${name}`);
    if (item) item.remove();
  }

  incrementQuestionCount() {
    const count = document.getElementById("question-count");
    if (count) count.innerText = Number(count.innerText || 0) + 1;
  }

  renderQuestionCard({ kind, sender, text, original }) {
    const list = document.getElementById("teacher-questions");
    if (!list) return;
    document.getElementById("teacher-empty")?.remove();
    const card = document.createElement("div");
    card.className =
      "bg-white border border-blue-100 p-3 rounded-xl shadow-sm animate-slide-up cursor-pointer hover:border-blue-300 transition-colors";
    card.innerHTML = `<div class="flex justify-between items-start mb-1"><span class="text-[10px] font-bold bg-blue-50 text-blue-600 px-1.5 py-0.5 rounded uppercase">${sender}</span><span class="text-[10px] font-black text-blue-500 uppercase tracking-tight">${kind}</span></div><p class="text-sm font-semibold text-gray-800 leading-snug">${text}</p><p class="text-xs text-gray-400 italic mt-1 truncate">${original}</p>`;
    list.prepend(card);
  }

  renderMicRequestCard(key, req) {
    const list = document.getElementById("teacher-questions");
    if (!list) return;
    document.getElementById("teacher-empty")?.remove();
    const card = document.createElement("div");
    card.className =
      "bg-white border border-emerald-100 p-3 rounded-xl shadow-sm animate-slide-up hover:border-emerald-300 transition-colors";
    card.innerHTML = `<div class="flex items-center justify-between gap-3"><div class="min-w-0"><div class="flex items-center gap-2"><span class="text-[10px] font-bold bg-emerald-50 text-emerald-700 px-1.5 py-0.5 rounded uppercase">${req.senderName}</span><span class="text-[10px] font-black text-emerald-600 uppercase tracking-tight">requests to speak</span></div><p class="text-[11px] text-gray-500 mt-1 truncate">Language: ${req.lang.toUpperCase()}</p></div><div class="flex gap-2"><button class="deny-btn w-8 h-8 rounded-lg flex items-center justify-center transition-colors" title="Deny"><i class="fa-solid fa-xmark"></i></button><button class="approve-btn btn-modern px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-2" title="Approve"><i class="fa-solid fa-check"></i></button></div></div>`;
    card.querySelector(".approve-btn").onclick = async () => {
      await this.approveMicRequest(key, req);
      card.remove();
    };
    card.querySelector(".deny-btn").onclick = async () => {
      await this.denyMicRequest(key);
      card.remove();
    };
    list.prepend(card);
  }

  renderHandRaiseCard(key, req) {
    const list = document.getElementById("teacher-questions");
    if (!list) return;
    document.getElementById("teacher-empty")?.remove();
    const card = document.createElement("div");
    card.className =
      "bg-white border border-amber-100 p-3 rounded-xl shadow-sm animate-slide-up hover:border-amber-300 transition-colors";
    card.innerHTML = `<div class="flex items-center justify-between gap-3"><div class="min-w-0"><div class="flex items-center gap-2"><span class="text-[10px] font-bold bg-amber-50 text-amber-700 px-1.5 py-0.5 rounded uppercase">${req.senderName}</span><span class="text-[10px] font-black text-amber-600 uppercase tracking-tight">requests access</span></div><p class="text-[11px] text-gray-500 mt-1 truncate">Language: ${req.lang.toUpperCase()}</p></div><div class="flex gap-2"><button class="deny-btn w-8 h-8 rounded-lg flex items-center justify-center transition-colors" title="Deny"><i class="fa-solid fa-xmark"></i></button><button class="approve-chat btn-modern px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold flex items-center gap-2" title="Approve"><i class="fa-solid fa-check"></i></button></div></div>`;
    card.querySelector(".approve-chat").onclick = async () => {
      await this.approveChatRequest(key, req);
      card.remove();
    };
    card.querySelector(".deny-btn").onclick = async () => {
      await this.denyChatRequest(key);
      card.remove();
    };
    list.prepend(card);
  }

  async approveMicRequest(key, req) {
    try {
      await push(ref(this.db, `chats/${this.state.room}/approvedAccess`), {
        speakerName: req.senderName,
        approvedAt: Date.now(),
        teacherLang: this.state.lang,
      });
      await remove(ref(this.db, `chats/${this.state.room}/requests/${key}`));
      this.showToast(`Approved: ${req.senderName}`, "success");
    } catch (e) {
      this.showToast("Approve failed: " + e.message, "error");
    }
  }

  async approveChatRequest(key, req) {
    try {
      await push(ref(this.db, `chats/${this.state.room}/approvedAccess`), {
        speakerName: req.senderName,
        approvedAt: Date.now(),
        teacherLang: this.state.lang,
      });
      await remove(ref(this.db, `chats/${this.state.room}/handRaises/${key}`));
      this.showToast(`Chat approved: ${req.senderName}`, "success");
    } catch (e) {
      this.showToast("Approve failed: " + e.message, "error");
    }
  }

  async denyMicRequest(key) {
    try {
      await remove(ref(this.db, `chats/${this.state.room}/requests/${key}`));
      this.showToast("Mic request denied", "info");
    } catch (e) {
      this.showToast("Deny failed: " + e.message, "error");
    }
  }

  async denyChatRequest(key) {
    try {
      await remove(ref(this.db, `chats/${this.state.room}/handRaises/${key}`));
      this.showToast("Chat request denied", "info");
    } catch (e) {
      this.showToast("Deny failed: " + e.message, "error");
    }
  }

  async revokeMic(name) {
    try {
      await this.removePendingEntries("requests", name);
      await this.removePendingEntries("handRaises", name);
      await push(
        ref(this.db, `chats/${this.state.room}/revokedSpeakers/${name}`),
        { timestamp: Date.now() },
      );
      this.showToast(`Revoked mic for ${name}`, "info");
    } catch (e) {
      this.showToast("Revoke failed: " + e.message, "error");
    }
  }
  async revokeChat(name) {
    try {
      await this.removePendingEntries("handRaises", name);
      await push(ref(this.db, `chats/${this.state.room}/revokedChat/${name}`), {
        timestamp: Date.now(),
      });
      this.showToast(`Revoked chat for ${name}`, "info");
    } catch (e) {
      this.showToast("Revoke failed: " + e.message, "error");
    }
  }

  async removePendingEntries(collection, name) {
    if (!this.state.room || !collection || !name) return;
    try {
      const snap = await get(
        ref(this.db, `chats/${this.state.room}/${collection}`),
      );
      if (!snap.exists()) return;
      const removals = [];
      snap.forEach((child) => {
        const val = child.val();
        const actor = val?.senderName || val?.speakerName || val?.name;
        if (actor === name) {
          removals.push(
            remove(
              ref(
                this.db,
                `chats/${this.state.room}/${collection}/${child.key}`,
              ),
            ),
          );
        }
      });
      await Promise.all(removals);
    } catch (err) {
      console.warn(`Failed to clear ${collection} for ${name}`, err);
    }
  }

  async kickStudent(name) {
    if (!name || !this.state.room) return;
    try {
      await set(ref(this.db, `chats/${this.state.room}/kicked/${name}`), {
        name,
        by: this.state.name || "teacher",
        timestamp: Date.now(),
      });
      await this.cleanupStudentRoomArtifacts(name);
      this.showToast(`Removed ${name}`, "info");
    } catch (e) {
      this.showToast("Remove failed: " + e.message, "error");
    }
  }

  renderStudentSpeechCard({
    sender,
    text,
    original,
    audioBase64,
    audioMimeType,
  }) {
    const list = document.getElementById("teacher-questions");
    if (!list) return;
    document.getElementById("teacher-empty")?.remove();
    const card = document.createElement("div");
    card.className =
      "bg-white border border-purple-100 p-3 rounded-xl shadow-sm animate-slide-up hover:border-purple-300 transition-colors";
    
    const audioId = `audio-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const btnId = `btn-${audioId}`;
    
    const audioSection = audioBase64
      ? `<div class="mt-2 flex items-center justify-between">
            <button id="${btnId}" class="play-audio w-10 h-10 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center hover:bg-purple-100 transition-all border border-purple-100" title="Play/Mute">
                <i class="fa-solid fa-volume-high"></i>
            </button>
            <span class="text-[10px] text-purple-400 font-bold uppercase tracking-wider">Audio Response</span>
         </div>`
      : '<div class="mt-2 text-[10px] text-gray-400 font-semibold">(Audio not included)</div>';
    
    card.innerHTML = `<div class="flex justify-between items-start mb-1 gap-2"><span class="text-[10px] font-bold bg-purple-50 text-purple-700 px-1.5 py-0.5 rounded uppercase">${sender}</span><span class="text-[10px] font-black text-purple-600 uppercase tracking-tight">student speech</span></div><p class="text-sm font-semibold text-gray-800 leading-snug">${text}</p><p class="text-xs text-gray-400 italic mt-1 truncate">${original}</p>${audioSection}`;
    
    if (audioBase64) {
      const audioUrl = URL.createObjectURL(
        new Blob(
          [Uint8Array.from(atob(audioBase64), (c) => c.codePointAt(0) ?? 0)],
          { type: audioMimeType || "audio/webm" }
        )
      );
      const audioObj = new Audio(audioUrl);
      this.setAudioOutputDevice(audioObj);
      
      // Store current audio for the card
      const audioState = { playing: true, object: audioObj, url: audioUrl };
      
      const toggle = () => this.toggleMessageAudio(btnId, audioState);
      card.querySelector(`#${btnId}`).onclick = toggle;
      
      audioObj.onended = () => {
        audioState.playing = false;
        const icon = document.querySelector(`#${btnId} i`);
        if (icon) icon.className = "fa-solid fa-volume-xmark";
      };

      // Auto-play once
      audioObj.play().catch(() => {
        audioState.playing = false;
        const icon = document.querySelector(`#${btnId} i`);
        if (icon) icon.className = "fa-solid fa-volume-xmark";
      });
    }
    list.prepend(card);
  }

  toggleMessageAudio(btnId, audioState) {
    const icon = document.querySelector(`#${btnId} i`);
    if (!icon) return;
    
    if (audioState.playing) {
      audioState.object.pause();
      audioState.playing = false;
      icon.className = "fa-solid fa-volume-xmark";
    } else {
      audioState.object.currentTime = 0;
      audioState.object.play();
      audioState.playing = true;
      icon.className = "fa-solid fa-volume-high";
    }
  }

  renderStudentChatCard({ sender, text, original }) {
    const list = document.getElementById("teacher-questions");
    if (!list) return;
    document.getElementById("teacher-empty")?.remove();
    const card = document.createElement("div");
    card.className =
      "bg-white border border-sky-100 p-3 rounded-xl shadow-sm animate-slide-up hover:border-sky-300 transition-colors";
    card.innerHTML = `<div class="flex justify-between items-start mb-1"><span class="text-[10px] font-bold bg-sky-50 text-sky-600 px-1.5 py-0.5 rounded uppercase">${sender}</span><span class="text-[10px] font-black text-sky-600 uppercase tracking-tight">chat</span></div><p class="text-sm font-semibold text-gray-800 leading-snug">${text}</p><p class="text-xs text-gray-400 italic mt-1 truncate">${original}</p>`;
    list.prepend(card);
  }

  playAudioFromBase64(base64, mimeType) {
    try {
      const url = URL.createObjectURL(
        new Blob(
          [Uint8Array.from(atob(base64), (c) => c.codePointAt(0) ?? 0)],
          {
            type: mimeType || "audio/webm",
          },
        ),
      );
      const a = new Audio(url);
      this.setAudioOutputDevice(a);
      this.state.isAudioPlaying = true;
      a.onended = () => {
        URL.revokeObjectURL(url);
        this.state.isAudioPlaying = false;
        this.state.audioGateUntil = Date.now() + 300;
      };
      a.onerror = () => {
        URL.revokeObjectURL(url);
        this.state.isAudioPlaying = false;
        this.state.audioGateUntil = Date.now() + 300;
      };
      a.play();
    } catch (e) {
      this.showToast("Audio play failed", "error");
    }
  }

  async toggleMic() {
    if (this.state.isMicActive) {
      this.stopDeepgram();
      this.state.isMicActive = false;
      this.updateMicUI(false);
    } else {
      try {
        await this.startDeepgram();
        this.state.isMicActive = true;
        this.updateMicUI(true);
        this.updateHeaderVisualizer(true);
        this.showToast("Broadcasting Live", "success");
      } catch (e) {
        this.showToast("Microphone Error: " + e.message, "error");
        this.state.isMicActive = false;
        this.updateMicUI(false);
        this.updateHeaderVisualizer(false);
      }
    }
  }

  async startDeepgram() {
    const stream = await navigator.mediaDevices.getUserMedia(
      this.audioConstraints,
    );
    if ("wakeLock" in navigator)
      this.wakeLock = await navigator.wakeLock
        .request("screen")
        .catch(() => null);
    this.dgClient = createClient(CREDENTIALS.DEEPGRAM);
    this.dgSocket = this.dgClient.listen.live({
      model: "nova-3",
      language: this.resolveDeepgramLang(this.state.lang),
      smart_format: true,
      interim_results: true,
      endpointing: 500,
      utterance_end_ms: 1500,
      vad_events: true,
      punctuate: true,
    });
    this.dgSocket.on(LiveTranscriptionEvents.Open, () => {
      this.mediaRecorder = new MediaRecorder(stream, {
        mimeType: "audio/webm",
      });
      this.mediaRecorder.ondataavailable = (e) => {
        if (
          !this.state.isAudioPlaying &&
          Date.now() >= this.state.audioGateUntil &&
          e.data.size > 0 &&
          this.dgSocket?.getReadyState() === 1
        )
          this.dgSocket.send(e.data);
      };
      this.mediaRecorder.start(150);
    });
    this.dgSocket.on(LiveTranscriptionEvents.Transcript, (data) => {
      const transcript = data.channel.alternatives[0].transcript;
      if (transcript && data.is_final)
        this.broadcastMessage(this.formatTranscriptForDisplay(transcript));
      const ui = document.getElementById("teacher-transcript");
      if (transcript && ui) ui.innerText = transcript;
    });
    this.dgSocket.on(LiveTranscriptionEvents.Error, (err) => {
      console.error("Deepgram teacher error:", err);
      this.showToast("Speech service error", "error");
      this.stopDeepgram();
      this.updateMicUI(false);
      this.state.isMicActive = false;
    });
  }

  stopDeepgram() {
    if (this.mediaRecorder) this.mediaRecorder.stop();
    if (this.dgSocket) this.dgSocket.finish();
    if (this.wakeLock) this.wakeLock.release();
    this.mediaRecorder = this.dgSocket = this.wakeLock = null;
    this.updateHeaderVisualizer(false);
  }

  updateStudentMicButton() {
    const micBtn = document.getElementById("mic-btn-student");
    const micIcon = document.getElementById("mic-icon-student");
    const micBtnSticky = document.getElementById("mic-btn-student-sticky");
    const micIconSticky = document.getElementById("mic-icon-student-sticky");

    if (this.student.recording) {
      if (micBtn) micBtn.classList.add("bg-red-500", "text-white", "animate-pulse");
      if (micIcon) micIcon.className = "fa-solid fa-microphone";
      if (micBtnSticky) micBtnSticky.classList.add("text-red-500");
      if (micIconSticky) micIconSticky.className = "fa-solid fa-microphone text-lg";
    } else if (this.student.approved) {
      if (micBtn) micBtn.classList.remove("bg-red-500", "text-white", "animate-pulse");
      if (micBtn) micBtn.classList.add("bg-emerald-500", "text-white");
      if (micIcon) micIcon.className = "fa-solid fa-microphone-lines";
      if (micBtnSticky) {
          micBtnSticky.classList.remove("text-red-500", "text-gray-500");
          micBtnSticky.classList.add("text-emerald-500");
      }
      if (micIconSticky) micIconSticky.className = "fa-solid fa-microphone-lines text-lg";
    } else {
      if (micBtn) micBtn.classList.remove("bg-red-500", "text-white", "animate-pulse", "bg-emerald-500");
      if (micIcon) micIcon.className = "fa-solid fa-microphone-lines";
      if (micBtnSticky) {
          micBtnSticky.classList.remove("text-red-500", "text-emerald-500");
          micBtnSticky.classList.add("text-gray-500");
      }
      if (micIconSticky) micIconSticky.className = "fa-solid fa-microphone-lines text-lg";
    }
  }

  updateMicUI(active) {
    const btn = document.getElementById("mic-btn"),
      btnSticky = document.getElementById("mic-btn-teacher-sticky"),
      iconSticky = document.getElementById("mic-icon-teacher-sticky"),
      bars = document.querySelectorAll("#mic-status div");
    if (active) {
      if (btn) {
        btn.classList.add("bg-red-500", "text-white", "mic-active-ring");
        btn.classList.remove("bg-gray-100", "text-gray-600");
        btn.innerHTML = '<i class="fa-solid fa-microphone"></i>';
      }
      if (btnSticky) btnSticky.classList.add("text-red-500");
      if (iconSticky) iconSticky.className = "fa-solid fa-microphone text-xl";
      bars.forEach((b) => b.classList.add("bg-red-400"));
    } else {
      if (btn) {
        btn.classList.remove("bg-red-500", "text-white", "mic-active-ring");
        btn.classList.add("bg-gray-100", "text-gray-600");
        btn.innerHTML = '<i class="fa-solid fa-microphone-slash text-sm"></i>';
      }
      if (btnSticky) btnSticky.classList.remove("text-red-500");
      if (iconSticky) iconSticky.className = "fa-solid fa-microphone-slash text-xl";
      bars.forEach((b) => b.classList.remove("bg-red-400"));
    }
  }

  broadcastMessage(text) {
    push(ref(this.db, `chats/${this.state.room}/messages`), {
      text,
      lang: this.state.lang,
      senderName: this.state.name,
      senderId: this.state.name,
      gender: this.state.gender,
      timestamp: Date.now(),
    });
  }

  sendQuestion() {
    const val = document.getElementById("q-input")?.value?.trim();
    if (!val) return;
    push(ref(this.db, `chats/${this.state.room}/questions`), {
      text: val,
      lang: this.state.lang,
      senderName: this.state.name,
      timestamp: Date.now(),
    });
    document.getElementById("q-input").value = "";
    this.toggleModal("question");
    this.showToast("Question Sent", "success");
  }

  sendReaction(emoji) {
    this.showToast(`Sent ${emoji}`, "success");
    const float = document.createElement("div");
    float.innerText = emoji;
    float.className =
      "fixed bottom-20 left-1/2 text-4xl pointer-events-none animate-bounce z-50";
    float.style.transition = "all 1s ease-out";
    document.body.appendChild(float);
    setTimeout(() => {
      float.style.transform = "translateY(-200px) scale(0)";
      float.style.opacity = "0";
      setTimeout(() => float.remove(), 1000);
    }, 50);
    if (this.state.role === "student" && this.state.room)
      push(ref(this.db, `chats/${this.state.room}/reactions`), {
        emoji,
        senderName: this.state.name,
        timestamp: Date.now(),
      }).catch(() => {});
  }

  async translateText(text, sl, tl) {
    if (!text || !sl || !tl || sl === tl) return text;
    try {
      const res = await fetch(
        `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sl}&tl=${tl}&dt=t&q=${encodeURI(text)}`,
      );
      return (await res.json())[0][0][0];
    } catch (e) {
      return text;
    }
  }
  copyCode() {
    this.writeClipboardText(this.state.room)
      .then(() => this.showToast("Copied to clipboard", "success"))
      .catch(() => this.showToast("Clipboard permission required", "error"));
  }

  copyInviteLink() {
    const inviteUrl = this.getInviteUrl();
    if (!inviteUrl) return;
    this.writeClipboardText(inviteUrl)
      .then(() => this.showToast("Invite link copied", "success"))
      .catch(() => this.showToast("Clipboard permission required", "error"));
  }

  shareInviteWhatsApp() {
    const inviteUrl = this.getInviteUrl();
    if (!inviteUrl) return;
    const message = `Join my class: ${inviteUrl}`;
    const shareUrl = `https://wa.me/?text=${encodeURIComponent(message)}`;
    globalThis.open(shareUrl, "_blank", "noopener");
  }

  async writeClipboardText(text) {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const temp = document.createElement("textarea");
    temp.value = text;
    temp.setAttribute("readonly", "");
    temp.style.position = "fixed";
    temp.style.opacity = "0";
    document.body.appendChild(temp);
    temp.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(temp);
    if (!ok) throw new Error("copy failed");
  }

  showInstallPrompt() {
    const banner = document.getElementById("install-banner");
    const appRoot = document.getElementById("app");
    if (banner) {
      banner.classList.remove("hidden");
      banner.setAttribute("aria-hidden", "false");
    }
    if (appRoot) appRoot.classList.add("install-blurred");
  }

  hideInstallPrompt() {
    const banner = document.getElementById("install-banner");
    const appRoot = document.getElementById("app");
    if (banner) {
      banner.classList.add("hidden");
      banner.setAttribute("aria-hidden", "true");
    }
    if (appRoot) appRoot.classList.remove("install-blurred");
  }

  // PWA Install Modal
  checkInstallState() {
    const banner = document.getElementById("install-banner");
    if (!banner) return;

    const isStandalone =
      globalThis.matchMedia("(display-mode: standalone)").matches ||
      globalThis.navigator.standalone === true ||
      document.referrer.includes("android-app://") ||
      localStorage.getItem("pwa_installed") === "true";

    if (isStandalone) {
      this.hideInstallPrompt();
      return;
    }

    globalThis.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      this.deferredPrompt = e;
      if (sessionStorage.getItem("install_dismissed") === "true") return;
      this.showInstallPrompt();
    });

    globalThis.addEventListener("appinstalled", () => {
      this.hideInstallPrompt();
      this.deferredPrompt = null;
      localStorage.setItem("pwa_installed", "true");
      this.showToast("App installed successfully!", "success");
    });
  }

  async installApp() {
    if (!this.deferredPrompt) {
      this.showToast("Install not available", "error");
      return;
    }

    this.deferredPrompt.prompt();
    const { outcome } = await this.deferredPrompt.userChoice;

    if (outcome === "accepted") {
      localStorage.setItem("pwa_installed", "true");
      this.showToast("Installing...", "success");
    }
    this.deferredPrompt = null;
    this.hideInstallPrompt();
  }

  dismissInstall() {
    this.hideInstallPrompt();
    sessionStorage.setItem("install_dismissed", "true");
  }

  // Permission Requests
  async requestPermission(type = "microphone") {
    const modal = document.getElementById("permission-modal");
    const icon = document.getElementById("permission-icon");
    const title = document.getElementById("permission-title");
    const desc = document.getElementById("permission-desc");

    if (!modal) return;

    if (type === "microphone") {
      icon.className = "fa-solid fa-microphone";
      title.textContent = "Microphone Access";
      desc.textContent = "We need access to your microphone for real-time translation.";
    } else if (type === "notifications") {
      icon.className = "fa-solid fa-bell";
      title.textContent = "Enable Notifications";
      desc.textContent = "Get notified when students raise their hand or send messages.";
    }

    modal.classList.remove("hidden");
    modal.classList.add("flex");

    return new Promise((resolve) => {
      this.permissionCallback = resolve;
    });
  }

  async grantPermission() {
    const modal = document.getElementById("permission-modal");
    const title = document.getElementById("permission-title");
    
    if (title.textContent.includes("Microphone")) {
      try {
        await navigator.mediaDevices.getUserMedia({ audio: true });
        this.showToast("Microphone access granted", "success");
        if (this.permissionCallback) this.permissionCallback(true);
      } catch (e) {
        this.showToast("Microphone access denied", "error");
        if (this.permissionCallback) this.permissionCallback(false);
      }
    } else if (title.textContent.includes("Notifications")) {
      try {
        const permission = await Notification.requestPermission();
        if (permission === "granted") {
          this.showToast("Notifications enabled", "success");
          if (this.permissionCallback) this.permissionCallback(true);
        } else {
          this.showToast("Notifications denied", "error");
          if (this.permissionCallback) this.permissionCallback(false);
        }
      } catch (e) {
        this.showToast("Notifications not supported", "error");
        if (this.permissionCallback) this.permissionCallback(false);
      }
    }

    modal.classList.add("hidden");
    modal.classList.remove("flex");
    this.permissionCallback = null;
  }

  denyPermission() {
    const modal = document.getElementById("permission-modal");
    modal.classList.add("hidden");
    modal.classList.remove("flex");
    if (this.permissionCallback) this.permissionCallback(false);
    this.permissionCallback = null;
  }

  // Enable mic and chat controls for student after teacher approval
  enableStudentControls() {
    if (this.studentControlsEnabled) return;
    this.studentControlsEnabled = true;

    // Enable buttons
    const micBtns = [
      document.getElementById("mic-btn-student"),
      document.getElementById("mic-btn-student-sticky"),
    ];
    const chatBtns = [
      document.getElementById("chat-btn-student"),
      document.getElementById("chat-btn-student-sticky"),
    ];

    micBtns.forEach((btn) => {
      if (!btn) return;
      btn.disabled = false;
      btn.title = "Microphone";
      btn.classList.remove("cursor-not-allowed", "opacity-50");
      btn.classList.add("hover:bg-blue-50", "hover:text-blue-600");
      if (btn.classList.contains("text-gray-300")) {
        btn.classList.remove("text-gray-300");
        btn.classList.add("text-gray-600");
      }
    });

    chatBtns.forEach((btn) => {
      if (!btn) return;
      btn.disabled = false;
      btn.title = "Chat";
      btn.classList.remove("cursor-not-allowed", "opacity-50");
      btn.classList.add("hover:bg-blue-50", "hover:text-blue-600");
      if (btn.classList.contains("text-gray-300")) {
        btn.classList.remove("text-gray-300");
        btn.classList.add("text-gray-600");
      }
    });

    this.showToast("You can now use mic and chat!", "success");
  }
}

document.addEventListener("DOMContentLoaded", () => new SuccesApp());
export { SuccesApp };
