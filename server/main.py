import asyncio
import json
import os
from urllib.parse import quote

from pathlib import Path

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

import websockets
from dotenv import load_dotenv

load_dotenv()

GEMINI_BIDI_WS_BASE = (
    "wss://generativelanguage.googleapis.com/ws/"
    "google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
)


def _upstream_url(api_key: str) -> str:
    # Gemini Developer API accepts ?key=... in the WS URL.
    return f"{GEMINI_BIDI_WS_BASE}?key={quote(api_key)}"


app = FastAPI(title="Succes Gemini Live Proxy", version="0.1.0")
WEB_ROOT = (Path(__file__).resolve().parent.parent).resolve()
ALLOWED_ROOT_FILES = {
    "index.html",
    "auth.html",
    "history.html",
    "student-history.html",
    "teacher-agent.html",
    "gemini-live.html",
    "manifest.json",
    "manifest.webmanifest",
    "sw.js",
    "pwa_icon.png",
}


@app.get("/health")
def health():
    return JSONResponse({"ok": True})


@app.websocket("/ws/gemini-live")
async def ws_gemini_live(client: WebSocket):
    await client.accept()

    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        # 1011 = internal error; we use it to indicate misconfiguration.
        await client.send_text(
            json.dumps(
                {
                    "error": {
                        "message": "Server missing GEMINI_API_KEY environment variable."
                    }
                }
            )
        )
        await client.close(code=1011)
        return

    upstream = None
    try:
        upstream = await websockets.connect(
            _upstream_url(api_key),
            ping_interval=20,
            ping_timeout=20,
            max_size=8 * 1024 * 1024,
        )

        async def client_to_upstream():
            try:
                while True:
                    text = await client.receive_text()
                    await upstream.send(text)
            except WebSocketDisconnect:
                # Client went away.
                pass
            except Exception:
                # Any parse/transport error: end the session.
                pass
            finally:
                try:
                    await upstream.close()
                except Exception:
                    pass

        async def upstream_to_client():
            try:
                async for msg in upstream:
                    if isinstance(msg, bytes):
                        text = msg.decode("utf-8", errors="replace")
                    else:
                        text = msg
                    await client.send_text(text)
            except Exception:
                pass
            finally:
                try:
                    await client.close()
                except Exception:
                    pass

        t1 = asyncio.create_task(client_to_upstream())
        t2 = asyncio.create_task(upstream_to_client())
        done, pending = await asyncio.wait(
            {t1, t2}, return_when=asyncio.FIRST_COMPLETED
        )
        for task in pending:
            task.cancel()
        for task in done:
            _ = task.exception()  # surface exceptions for logs if any
    except Exception as e:
        try:
            await client.send_text(json.dumps({"error": {"message": str(e)}}))
        except Exception:
            pass
        try:
            await client.close(code=1011)
        except Exception:
            pass
    finally:
        try:
            if upstream is not None:
                await upstream.close()
        except Exception:
            pass


if (WEB_ROOT / "js").exists():
    app.mount("/js", StaticFiles(directory=str(WEB_ROOT / "js")), name="js")
if (WEB_ROOT / "css").exists():
    app.mount("/css", StaticFiles(directory=str(WEB_ROOT / "css")), name="css")
if (WEB_ROOT / "admin").exists():
    app.mount(
        "/admin",
        StaticFiles(directory=str(WEB_ROOT / "admin"), html=True),
        name="admin",
    )


@app.get("/")
def serve_index():
    path = WEB_ROOT / "index.html"
    if not path.exists():
        raise HTTPException(status_code=404)
    return FileResponse(str(path))


@app.get("/{path:path}")
def serve_allowed_root_file(path: str):
    # Only serve specific top-level assets (no directories).
    path = (path or "").lstrip("/")
    if not path or path.endswith("/"):
        raise HTTPException(status_code=404)
    if "/" in path or "\\" in path:
        raise HTTPException(status_code=404)
    if path not in ALLOWED_ROOT_FILES:
        raise HTTPException(status_code=404)

    file_path = WEB_ROOT / path
    if not file_path.exists():
        raise HTTPException(status_code=404)
    return FileResponse(str(file_path))
