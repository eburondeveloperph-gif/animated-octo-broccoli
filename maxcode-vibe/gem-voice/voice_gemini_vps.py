#!/usr/bin/env python3
"""Voice bridge: microphone -> Gemini CLI over SSH -> spoken reply via Deepgram."""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import tempfile
from typing import Any
from urllib.parse import urlencode
import wave

DEFAULT_REMOTE_COMMAND = "/usr/local/bin/gemini-oneshot"
DEFAULT_DEEPGRAM_BASE_URL = "https://api.deepgram.com"
DEFAULT_STT_MODEL = "nova-3"
DEFAULT_TTS_MODEL = "aura-2-thalia-en"
DEFAULT_TTS_MAX_CHARS = 2000

ANSI_RE = re.compile(r"\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])")


def _import_requests():
    try:
        import requests  # type: ignore
    except ImportError as exc:
        raise SystemExit(
            "Missing dependency: requests. Install with: python3 -m pip install requests"
        ) from exc
    return requests


def run_command(
    cmd: list[str],
    *,
    input_text: str | None = None,
    timeout: int | None = None,
) -> subprocess.CompletedProcess[str]:
    result = subprocess.run(
        cmd,
        input=input_text,
        text=True,
        capture_output=True,
        timeout=timeout,
        check=False,
    )
    if result.returncode == 0:
        return result

    stderr = (result.stderr or "").strip()
    stdout = (result.stdout or "").strip()
    detail = stderr if stderr else stdout
    raise RuntimeError(f"Command failed ({result.returncode}): {' '.join(cmd)}\n{detail}")


def ensure_prereqs(deepgram_api_key: str | None) -> str:
    if not deepgram_api_key:
        raise SystemExit("DEEPGRAM_API_KEY is not set in your shell.")
    if not shutil.which("ssh"):
        raise SystemExit("ssh is not installed.")
    return deepgram_api_key


def record_audio(out_path: Path, duration: float, sample_rate: int) -> None:
    try:
        import sounddevice as sd
    except ImportError as exc:
        raise SystemExit(
            "Missing dependency: sounddevice. Install with: python3 -m pip install sounddevice"
        ) from exc

    frames = int(duration * sample_rate)
    print(f"Listening for {duration:.1f}s...")
    audio = sd.rec(frames, samplerate=sample_rate, channels=1, dtype="int16")
    sd.wait()

    with wave.open(str(out_path), "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(sample_rate)
        wav_file.writeframes(audio.tobytes())


def _deepgram_error_text(response: Any) -> str:
    try:
        payload = response.json()
    except Exception:
        payload = None
    if isinstance(payload, dict):
        if "err_msg" in payload and isinstance(payload["err_msg"], str):
            return payload["err_msg"]
        if "error" in payload and isinstance(payload["error"], str):
            return payload["error"]
        if "message" in payload and isinstance(payload["message"], str):
            return payload["message"]
    text = (response.text or "").strip()
    return text[:500] if text else "unknown error"


def transcribe_audio(
    *,
    deepgram_api_key: str,
    deepgram_base_url: str,
    audio_path: Path,
    model: str,
    language: str,
    timeout: int,
) -> str:
    requests = _import_requests()
    params = {
        "model": model,
        "smart_format": "true",
        "punctuate": "true",
    }
    if language:
        params["language"] = language

    endpoint = f"{deepgram_base_url.rstrip('/')}/v1/listen?{urlencode(params)}"
    headers = {
        "Authorization": f"Token {deepgram_api_key}",
        "Content-Type": "audio/wav",
        "Accept": "application/json",
    }

    with audio_path.open("rb") as audio_file:
        response = requests.post(endpoint, headers=headers, data=audio_file, timeout=timeout)

    if not response.ok:
        raise RuntimeError(
            f"Deepgram STT failed ({response.status_code}): {_deepgram_error_text(response)}"
        )

    payload = response.json()
    transcript = (
        payload.get("results", {})
        .get("channels", [{}])[0]
        .get("alternatives", [{}])[0]
        .get("transcript", "")
    )
    if not isinstance(transcript, str):
        return ""
    return transcript.strip()


def strip_ansi(value: str) -> str:
    return ANSI_RE.sub("", value)


def ask_gemini(
    *,
    ssh_target: str,
    ssh_identity: str | None,
    ssh_port: int,
    remote_command: str,
    prompt: str,
    timeout: int,
) -> str:
    cmd = ["ssh", "-p", str(ssh_port), "-o", "BatchMode=yes"]
    if ssh_identity:
        cmd.extend(["-i", ssh_identity])
    cmd.extend([ssh_target, "bash", "-lc", remote_command])

    result = run_command(cmd, input_text=prompt, timeout=timeout)
    text = strip_ansi((result.stdout or "").strip())
    if not text:
        raise RuntimeError("Gemini returned an empty response.")
    return text


def speak_text(
    *,
    deepgram_api_key: str,
    deepgram_base_url: str,
    text: str,
    out_path: Path,
    model: str,
    max_chars: int,
    timeout: int,
) -> None:
    requests = _import_requests()
    safe_text = text.strip()[:max_chars]
    if not safe_text:
        raise RuntimeError("TTS input is empty.")

    endpoint = f"{deepgram_base_url.rstrip('/')}/v1/speak?{urlencode({'model': model})}"
    headers = {
        "Authorization": f"Token {deepgram_api_key}",
        "Content-Type": "application/json",
    }
    response = requests.post(
        endpoint,
        headers=headers,
        json={"text": safe_text},
        timeout=timeout,
    )
    if not response.ok:
        raise RuntimeError(
            f"Deepgram TTS failed ({response.status_code}): {_deepgram_error_text(response)}"
        )
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(response.content)


def play_audio(file_path: Path) -> None:
    system = platform.system()
    candidates: list[list[str]] = []
    if system == "Darwin":
        candidates = [["afplay", str(file_path)]]
    elif system == "Linux":
        candidates = [
            ["ffplay", "-nodisp", "-autoexit", str(file_path)],
            ["aplay", str(file_path)],
            ["paplay", str(file_path)],
        ]
    elif system == "Windows":
        candidates = [
            [
                "powershell",
                "-NoProfile",
                "-Command",
                f"(New-Object Media.SoundPlayer '{file_path}').PlaySync();",
            ]
        ]

    for candidate in candidates:
        if shutil.which(candidate[0]):
            subprocess.run(candidate, check=False)
            return

    print(f"No audio player found; reply audio saved at {file_path}")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Talk to remote Gemini CLI over SSH with Deepgram voice input/output."
    )
    parser.add_argument("--ssh-target", default="root@168.231.78.113")
    parser.add_argument("--ssh-port", type=int, default=22)
    parser.add_argument(
        "--ssh-identity",
        default=str(Path.home() / ".ssh/gemini_vps"),
        help="Path to SSH private key (set empty string to use default agent key).",
    )
    parser.add_argument(
        "--remote-command",
        default=DEFAULT_REMOTE_COMMAND,
        help="Command run on the VPS; should read prompt from stdin and write reply to stdout.",
    )
    parser.add_argument("--listen-seconds", type=float, default=8.0)
    parser.add_argument("--sample-rate", type=int, default=16000)
    parser.add_argument("--language", default="en")
    parser.add_argument("--stt-model", default=DEFAULT_STT_MODEL)
    parser.add_argument("--tts-model", default=DEFAULT_TTS_MODEL)
    parser.add_argument("--tts-max-chars", type=int, default=DEFAULT_TTS_MAX_CHARS)
    parser.add_argument("--ssh-timeout", type=int, default=180)
    parser.add_argument("--deepgram-timeout", type=int, default=120)
    parser.add_argument(
        "--deepgram-base-url",
        default=DEFAULT_DEEPGRAM_BASE_URL,
        help="Deepgram API base URL. Example EU endpoint: https://api.eu.deepgram.com",
    )
    parser.add_argument("--no-play", action="store_true", help="Skip audio playback.")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    ssh_identity = args.ssh_identity.strip() if args.ssh_identity else ""
    deepgram_api_key = ensure_prereqs(os.getenv("DEEPGRAM_API_KEY"))

    temp_dir = Path(tempfile.mkdtemp(prefix="gemini-voice-"))
    mic_audio = temp_dir / "input.wav"
    reply_audio = temp_dir / "reply.mp3"

    print("Voice bridge is ready (Deepgram STT/TTS + Gemini SSH).")
    print("Press Enter to talk. Type q then Enter to quit.")

    while True:
        token = input("> ").strip().lower()
        if token in {"q", "quit", "exit"}:
            break

        try:
            record_audio(mic_audio, args.listen_seconds, args.sample_rate)
            prompt = transcribe_audio(
                deepgram_api_key=deepgram_api_key,
                deepgram_base_url=args.deepgram_base_url,
                audio_path=mic_audio,
                model=args.stt_model,
                language=args.language,
                timeout=args.deepgram_timeout,
            )
            if not prompt:
                print("No speech detected. Try again.")
                continue

            print(f"You: {prompt}")
            reply = ask_gemini(
                ssh_target=args.ssh_target,
                ssh_identity=ssh_identity if ssh_identity else None,
                ssh_port=args.ssh_port,
                remote_command=args.remote_command,
                prompt=prompt,
                timeout=args.ssh_timeout,
            )
            print(f"Gemini: {reply}")
            speak_text(
                deepgram_api_key=deepgram_api_key,
                deepgram_base_url=args.deepgram_base_url,
                text=reply,
                out_path=reply_audio,
                model=args.tts_model,
                max_chars=args.tts_max_chars,
                timeout=args.deepgram_timeout,
            )
            if not args.no_play:
                play_audio(reply_audio)
            else:
                print(f"Reply audio saved: {reply_audio}")
        except KeyboardInterrupt:
            print("\nStopping.")
            break
        except Exception as exc:  # pragma: no cover - interactive utility
            print(f"Error: {exc}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
