#!/usr/bin/env python3
"""Local Hugging Face image generation helper for Bobby."""

from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import time
import uuid


def _clamp_int(value: object, default: int, min_v: int, max_v: int, step: int = 1) -> int:
    try:
        parsed = int(float(value))
    except Exception:
        parsed = default
    parsed = max(min_v, min(max_v, parsed))
    if step > 1:
        parsed -= parsed % step
        if parsed < min_v:
            parsed = min_v
    return parsed


def _clamp_float(value: object, default: float, min_v: float, max_v: float) -> float:
    try:
        parsed = float(value)
    except Exception:
        parsed = default
    return max(min_v, min(max_v, parsed))


def _load_pipeline(model_id: str, hf_token: str | None):
    import torch
    from diffusers import AutoPipelineForText2Image

    device = "cuda" if torch.cuda.is_available() else "cpu"
    dtype = torch.float16 if device == "cuda" else torch.float32

    kwargs: dict[str, object] = {
        "torch_dtype": dtype,
    }
    if hf_token:
        kwargs["token"] = hf_token

    try:
        pipe = AutoPipelineForText2Image.from_pretrained(model_id, **kwargs)
    except TypeError:
        if "token" in kwargs:
            kwargs.pop("token")
            kwargs["use_auth_token"] = hf_token
        pipe = AutoPipelineForText2Image.from_pretrained(model_id, **kwargs)

    pipe = pipe.to(device)
    pipe.enable_attention_slicing()
    if hasattr(pipe, "enable_vae_tiling"):
        pipe.enable_vae_tiling()
    return pipe, device


def main() -> int:
    raw = sys.stdin.read().strip()
    if not raw:
        print(json.dumps({"ok": False, "error": "Missing JSON payload"}))
        return 1

    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        print(json.dumps({"ok": False, "error": f"Invalid JSON payload: {exc}"}))
        return 1

    prompt = str(payload.get("prompt") or "").strip()
    if not prompt:
        print(json.dumps({"ok": False, "error": "Prompt is empty"}))
        return 1

    model_id = str(payload.get("modelId") or os.environ.get("BOBBY_HF_MODEL_ID") or "segmind/tiny-sd")
    hf_token = str(os.environ.get("HF_TOKEN") or os.environ.get("HUGGINGFACE_TOKEN") or "").strip() or None

    width = _clamp_int(payload.get("width"), 512, 256, 768, 8)
    height = _clamp_int(payload.get("height"), 512, 256, 768, 8)
    steps = _clamp_int(payload.get("steps"), 10, 4, 30)
    guidance = _clamp_float(payload.get("guidance"), 6.5, 0.0, 14.0)
    seed_raw = payload.get("seed")
    seed: int | None
    if seed_raw is None or seed_raw == "":
        seed = None
    else:
        seed = _clamp_int(seed_raw, 42, 0, 2147483647)

    negative_prompt = str(payload.get("negativePrompt") or "").strip()

    output_dir = Path(str(payload.get("outputDir") or Path(__file__).resolve().parents[1] / "generated"))
    output_dir.mkdir(parents=True, exist_ok=True)

    try:
        pipe, device = _load_pipeline(model_id, hf_token)

        generator = None
        if seed is not None:
            import torch

            generator = torch.Generator(device=device).manual_seed(seed)

        args = {
            "prompt": prompt,
            "negative_prompt": negative_prompt,
            "num_inference_steps": steps,
            "guidance_scale": guidance,
            "width": width,
            "height": height,
        }
        if generator is not None:
            args["generator"] = generator

        result = pipe(**args)
        image = result.images[0]

        file_name = f"bobby-{int(time.time())}-{uuid.uuid4().hex[:10]}.png"
        output_path = output_dir / file_name
        image.save(output_path)

        print(
            json.dumps(
                {
                    "ok": True,
                    "fileName": file_name,
                    "path": str(output_path),
                    "model": model_id,
                    "device": device,
                }
            )
        )
        return 0
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
