# Bobby Image Operator

Telephone-style image operator app for Master E.

## Features

1. Dial `26229` to connect Bobby.
2. Ollama rewrites natural requests into stronger image prompts.
3. Local Hugging Face model generation via Diffusers (`segmind/tiny-sd` by default).
4. Mobile-first dialer UI.

## Hugging Face model reference

- Default model: `segmind/tiny-sd` (lightweight SD variant)
  - https://huggingface.co/segmind/tiny-sd

## Setup

```bash
cd /opt/gem-voice/bobby
python3 -m venv .venv
. .venv/bin/activate
pip install --upgrade pip
pip install --index-url https://download.pytorch.org/whl/cpu torch
pip install -r requirements.txt
cp .env.example .env
# edit .env: set HF_TOKEN and BOBBY_OLLAMA_MODEL
```

## Run

```bash
cd /opt/gem-voice/bobby
set -a
source .env
set +a
node server.js
```

Open:

- `http://localhost:3305`

## Notes

- First generation can take longer because model weights are downloaded and loaded.
- CPU-only servers work but are slower than CUDA.
