#!/usr/bin/env python3
"""Small JSON-RPC style SQLite helper for operator memory and task logs."""

from __future__ import annotations

import json
from pathlib import Path
import sqlite3
import sys
from typing import Any


def utc_now() -> str:
    import datetime as _dt

    return _dt.datetime.utcnow().replace(microsecond=0).isoformat() + "Z"


def conn_for(db_path: str) -> sqlite3.Connection:
    path = Path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    return conn


def init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS sessions (
            id TEXT PRIMARY KEY,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            source TEXT NOT NULL DEFAULT 'session',
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_messages_session_id ON messages(session_id, id);
        CREATE INDEX IF NOT EXISTS idx_messages_id ON messages(id);

        CREATE TABLE IF NOT EXISTS tasks (
            job_id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            command TEXT NOT NULL,
            status TEXT NOT NULL,
            update_for_job_id TEXT,
            output TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tasks_session_id ON tasks(session_id, updated_at);

        CREATE TABLE IF NOT EXISTS task_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            job_id TEXT NOT NULL,
            stream TEXT NOT NULL,
            line TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_task_logs_session ON task_logs(session_id, id);
        CREATE INDEX IF NOT EXISTS idx_task_logs_job ON task_logs(job_id, id);

        CREATE TABLE IF NOT EXISTS events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            event_type TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id, id);
        """
    )
    conn.commit()


def as_rows(rows: list[sqlite3.Row]) -> list[dict[str, Any]]:
    return [dict(row) for row in rows]


def action_create_session(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    session_id = str(payload.get("session_id") or "").strip()
    if not session_id:
        raise ValueError("session_id is required")
    now = utc_now()
    conn.execute(
        """
        INSERT INTO sessions (id, created_at, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at
        """,
        (session_id, now, now),
    )
    conn.commit()
    return {"ok": True}


def action_touch_session(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    session_id = str(payload.get("session_id") or "").strip()
    if not session_id:
        raise ValueError("session_id is required")
    conn.execute("UPDATE sessions SET updated_at=? WHERE id=?", (utc_now(), session_id))
    conn.commit()
    return {"ok": True}


def action_add_message(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    session_id = str(payload.get("session_id") or "").strip()
    role = str(payload.get("role") or "").strip() or "user"
    content = str(payload.get("content") or "").strip()
    source = str(payload.get("source") or "session").strip()
    if not session_id or not content:
        raise ValueError("session_id and content are required")
    now = utc_now()
    conn.execute(
        "INSERT INTO messages (session_id, role, content, source, created_at) VALUES (?, ?, ?, ?, ?)",
        (session_id, role, content, source, now),
    )
    conn.execute("UPDATE sessions SET updated_at=? WHERE id=?", (now, session_id))
    conn.commit()
    return {"ok": True}


def action_add_event(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    session_id = str(payload.get("session_id") or "").strip()
    event_type = str(payload.get("event_type") or "").strip()
    event_payload = payload.get("payload") or {}
    if not session_id or not event_type:
        raise ValueError("session_id and event_type are required")
    now = utc_now()
    conn.execute(
        "INSERT INTO events (session_id, event_type, payload_json, created_at) VALUES (?, ?, ?, ?)",
        (session_id, event_type, json.dumps(event_payload, ensure_ascii=True), now),
    )
    conn.execute("UPDATE sessions SET updated_at=? WHERE id=?", (now, session_id))
    conn.commit()
    return {"ok": True}


def action_upsert_task(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    job_id = str(payload.get("job_id") or "").strip()
    session_id = str(payload.get("session_id") or "").strip()
    command = str(payload.get("command") or "").strip()
    status = str(payload.get("status") or "").strip() or "queued"
    update_for_job_id = str(payload.get("update_for_job_id") or "").strip() or None
    if not job_id or not session_id or not command:
        raise ValueError("job_id, session_id, command are required")
    now = utc_now()
    conn.execute(
        """
        INSERT INTO tasks (job_id, session_id, command, status, update_for_job_id, output, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
        ON CONFLICT(job_id) DO UPDATE SET
            status=excluded.status,
            command=excluded.command,
            update_for_job_id=excluded.update_for_job_id,
            updated_at=excluded.updated_at
        """,
        (job_id, session_id, command, status, update_for_job_id, now, now),
    )
    conn.execute("UPDATE sessions SET updated_at=? WHERE id=?", (now, session_id))
    conn.commit()
    return {"ok": True}


def action_update_task(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    job_id = str(payload.get("job_id") or "").strip()
    status = str(payload.get("status") or "").strip() or "done"
    output = payload.get("output")
    if not job_id:
        raise ValueError("job_id is required")
    now = utc_now()
    conn.execute(
        "UPDATE tasks SET status=?, output=?, updated_at=? WHERE job_id=?",
        (status, output, now, job_id),
    )
    conn.commit()
    return {"ok": True}


def action_add_task_logs(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    session_id = str(payload.get("session_id") or "").strip()
    job_id = str(payload.get("job_id") or "").strip()
    logs = payload.get("logs") or []
    if not session_id or not job_id:
        raise ValueError("session_id and job_id are required")
    if not isinstance(logs, list):
        raise ValueError("logs must be an array")
    now = utc_now()
    rows = []
    for item in logs:
        if not isinstance(item, dict):
            continue
        line = str(item.get("line") or "").strip()
        if not line:
            continue
        stream = str(item.get("stream") or "stdout").strip() or "stdout"
        created_at = str(item.get("created_at") or now)
        rows.append((session_id, job_id, stream, line, created_at))
    if rows:
        conn.executemany(
            "INSERT INTO task_logs (session_id, job_id, stream, line, created_at) VALUES (?, ?, ?, ?, ?)",
            rows,
        )
        conn.execute("UPDATE sessions SET updated_at=? WHERE id=?", (now, session_id))
        conn.commit()
    return {"ok": True, "inserted": len(rows)}


def action_get_recent_context(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    session_id = str(payload.get("session_id") or "").strip()
    limit_messages = int(payload.get("limit_messages") or 12)
    limit_tasks = int(payload.get("limit_tasks") or 5)
    limit_messages = max(1, min(limit_messages, 80))
    limit_tasks = max(1, min(limit_tasks, 30))

    session_rows = as_rows(
        conn.execute(
            """
            SELECT role, content, source, created_at, session_id
            FROM messages
            WHERE session_id=?
            ORDER BY id DESC
            LIMIT ?
            """,
            (session_id, limit_messages),
        ).fetchall()
    )
    session_rows.reverse()

    historical_rows = as_rows(
        conn.execute(
            """
            SELECT role, content, source, created_at, session_id
            FROM messages
            WHERE session_id<>?
            ORDER BY id DESC
            LIMIT ?
            """,
            (session_id, limit_messages),
        ).fetchall()
    )
    historical_rows.reverse()

    task_rows = as_rows(
        conn.execute(
            """
            SELECT job_id, session_id, status, command, update_for_job_id, output, updated_at
            FROM tasks
            ORDER BY updated_at DESC
            LIMIT ?
            """,
            (limit_tasks,),
        ).fetchall()
    )
    return {
        "ok": True,
        "session_messages": session_rows,
        "historical_messages": historical_rows,
        "tasks": task_rows,
    }


def action_get_task_logs(conn: sqlite3.Connection, payload: dict[str, Any]) -> dict[str, Any]:
    session_id = str(payload.get("session_id") or "").strip()
    job_id = str(payload.get("job_id") or "").strip()
    limit = int(payload.get("limit") or 200)
    limit = max(1, min(limit, 1000))
    if not session_id:
        raise ValueError("session_id is required")

    if job_id:
        rows = as_rows(
            conn.execute(
                """
                SELECT job_id, stream, line, created_at
                FROM task_logs
                WHERE session_id=? AND job_id=?
                ORDER BY id DESC
                LIMIT ?
                """,
                (session_id, job_id, limit),
            ).fetchall()
        )
    else:
        rows = as_rows(
            conn.execute(
                """
                SELECT job_id, stream, line, created_at
                FROM task_logs
                WHERE session_id=?
                ORDER BY id DESC
                LIMIT ?
                """,
                (session_id, limit),
            ).fetchall()
        )
    rows.reverse()
    return {"ok": True, "logs": rows}


def main() -> int:
    raw = sys.stdin.read().strip()
    if not raw:
        print(json.dumps({"error": "Missing JSON input"}))
        return 1

    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        print(json.dumps({"error": f"Invalid JSON input: {exc}"}))
        return 1

    action = str(payload.get("action") or "").strip()
    db_path = str(payload.get("db_path") or "").strip()
    if not action:
        print(json.dumps({"error": "action is required"}))
        return 1
    if not db_path:
        print(json.dumps({"error": "db_path is required"}))
        return 1

    handlers = {
        "init": lambda conn, p: (init_schema(conn) or {"ok": True}),
        "create_session": action_create_session,
        "touch_session": action_touch_session,
        "add_message": action_add_message,
        "add_event": action_add_event,
        "upsert_task": action_upsert_task,
        "update_task": action_update_task,
        "add_task_logs": action_add_task_logs,
        "get_recent_context": action_get_recent_context,
        "get_task_logs": action_get_task_logs,
    }

    if action not in handlers:
        print(json.dumps({"error": f"Unsupported action: {action}"}))
        return 1

    try:
        conn = conn_for(db_path)
        init_schema(conn)
        result = handlers[action](conn, payload)
        print(json.dumps(result, ensure_ascii=True))
        return 0
    except Exception as exc:  # pragma: no cover - utility script
        print(json.dumps({"error": str(exc)}, ensure_ascii=True))
        return 1
    finally:
        try:
            conn.close()  # type: ignore[name-defined]
        except Exception:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
