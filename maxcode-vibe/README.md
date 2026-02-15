# Orbit Zero

Local-first coding chatbot UI (v0.app-inspired) that talks to a local [Ollama](https://ollama.com) runtime.

Default model: `minimax-m2.5`

## Getting Started

### 1) Start Ollama

```bash
ollama pull minimax-m2.5
ollama serve
```

Ollama runs on `http://127.0.0.1:11434` by default.

### 2) Run Orbit Zero

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

## Configuration (Optional)

Environment variables:

- `OLLAMA_HOST` (default `http://127.0.0.1:11434`)
- `ORBIT_ZERO_MODEL` (default `minimax-m2.5`)

Example:

```bash
OLLAMA_HOST=http://127.0.0.1:11434 ORBIT_ZERO_MODEL=minimax-m2.5 npm run dev
```

## Notes

- Orbit Zero proxies requests through `src/app/api/chat/route.ts` to avoid browser CORS issues.
- If Orbit Zero says “Ollama offline”, ensure Ollama is running and the model is installed.

## Production Build

```bash
npm run build
npm start
```
