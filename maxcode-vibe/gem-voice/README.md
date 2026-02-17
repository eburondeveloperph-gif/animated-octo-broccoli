# Operator Dialer (Mobile-First + Personality Chat)

This build now has:
1. iPhone-style dialer UI (mobile-first and responsive).
2. Messaging tab with two modes:
   - `Chat`: natural conversation with Ollama personality.
   - `Execute`: send jobs to Gemini CLI on VPS.
3. Voice command flow:
   - Browser mic -> Deepgram STT -> Gemini execution -> callback report + Deepgram TTS.
4. Custom ringtone for outgoing dialing and incoming callback:
   - `/assets/ringtone.mp3`
5. Live task logs panel:
   - Logs icon in messages header.
   - Streams real-time stdout/stderr while Gemini jobs run.
   - Supports refresh from persisted history.
6. Persistent shared memory:
   - SQLite memory DB stores sessions, messages, tasks, task logs, and events.
   - Ollama chat replies and Gemini task prompts both read this memory for context recall.

## Core flow

1. Dial `54321`, tap `Call`.
2. Operator greets you.
3. Use:
   - `Hold To Talk` for voice command execution.
   - `Messages` tab for chat or task execution text.
4. When task finishes, UI receives `Incoming Callback`.
5. Tap `Answer` to hear the completion update.

## Environment

```bash
export PORT="5050"
export DIAL_CODE="54321"

export DEEPGRAM_API_KEY="YOUR_DEEPGRAM_KEY"
export DEEPGRAM_BASE_URL="https://api.deepgram.com"
export DEEPGRAM_STT_MODEL="nova-3"
export DEEPGRAM_TTS_MODEL="aura-2-zeus-en"
export DEEPGRAM_TTS_ENCODING="linear16"
export DEEPGRAM_TTS_CONTAINER="none"
export DEEPGRAM_TTS_SAMPLE_RATE="24000"
export DEEPGRAM_TTS_ACCEPT="audio/l16;rate=24000"
export DEEPGRAM_TIMEOUT_MS="120000"

export OLLAMA_BASE_URL="http://127.0.0.1:11434"
export OLLAMA_MODEL="llama3.1"
export OLLAMA_TIMEOUT_MS="45000"
export OPERATOR_PERSONA="You are Nova speaking to Master E. Be conversational, concise, TTS-friendly, and add light professional humor."

export SSH_TARGET="root@168.231.78.113"
export SSH_PORT="22"
export SSH_IDENTITY="$HOME/.ssh/gemini_vps"
export REMOTE_COMMAND="/usr/local/bin/gemini-oneshot"
export GEMINI_TIMEOUT_MS="900000"

export MEMORY_DB_PATH="/opt/gem-voice/data/conversation_memory.db"
export MEMORY_DB_HELPER="/opt/gem-voice/scripts/memory_db.py"
export MEMORY_DB_TIMEOUT_MS="5000"
```

## Run

```bash
cd /Users/master/Desktop/mainapp/maxcode-vibe/gem-voice
npm start
```

Open:
- `http://localhost:5050`
- or server-hosted URL `http://168.231.78.113:5050`

## Notes

- If `OLLAMA_MODEL` is not set, personality chat falls back to deterministic replies.
- Microphone access usually requires secure context on mobile browsers.
- Rotate secrets if they were shared in chat.

## Task logs API

- `GET /api/tasks/:sessionId/logs?limit=250`
- Optional job filter: `GET /api/tasks/:sessionId/logs?jobId=<job-id>&limit=500`

## Follow-up updates to running task

- If the UI already has an active job id, execute requests automatically include `updateForJobId`.
- Voice endpoint: `POST /api/command/:sessionId?updateForJobId=<job-id>`
- Text endpoint: `POST /api/command-text/:sessionId` body `{ "text": "...", "updateForJobId": "<job-id>" }`
