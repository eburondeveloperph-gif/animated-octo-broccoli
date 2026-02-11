# Eburon Class - Technical Documentation & Porting Guide

This document provides a comprehensive overview of the Eburon Class architecture and instructions for future developers to recreate this functionality in a Flutter application.

## 1. System Architecture

Eburon Class is a real-time, multi-modal hybrid learning platform built using a "thin-client" model where the browser (or native app) handles I/O and orchestration, while cloud services provide the AI heavy-lifting.

### Core Stack

- **Database (Data Plane)**: Firebase Realtime Database (RTDB). Handles presence, messaging, requests, and control signals.
- **Speech-to-Text (STT)**: Deepgram (Web SDK) for teacher broadcast, Web Speech API (Browser native) for student capture.
- **Translation**: Google Translate API (v2) for text-to-text translation.
- **Text-to-Speech (TTS)**: Cartesia AI for high-fidelity, low-latency voice synthesis for the teacher.
- **Hosting/PWA**: Firebase Hosting with a Service Worker for offline-ready performance.

## 2. Data Flow & Communication

The app uses a hierarchical structure in Firebase RTDB under `chats/$roomCode/`.

### Paths and Signal Types

- `messages/`: Broadcasts from the teacher. Students listen and translate to their local language.
- `questions/`: Student text questions.
- `requests/`: Mic requests from students.
- `approvedSpeakers/`: Control node where teacher signals a student is allowed to speak.
- `revokedSpeakers/`: Control node where teacher signals a student must stop speaking.
- `studentResponses/`: Holds student speech transcripts and optional audio blobs (base64).
- `handRaises/`: Student requests for text chat access.
- `approvedChat/` / `revokedChat/`: Control nodes for student chat access.

### The "Control Loop"

1. **Request**: Student pushes to `requests/`.
2. **Approve**: Teacher UI detects request, teacher clicks "Approve", push to `approvedSpeakers/`.
3. **Listen**: Student client detects their name in `approvedSpeakers/`, starts mic.
4. **Revoke**: Teacher clicks "Stop Mic", push to `revokedSpeakers/`.
5. **Enforce**: Student client detects revocation, stops recording immediately.

## 3. Flutter Porting Guide

To recreate this app in Flutter, follow these implementation steps:

### A. Core Dependencies

- `firebase_core`, `firebase_database`: For the real-time data plane.
- `speech_to_text`: For student STT (equivalent to Web Speech API).
- `record`: For capturing student audio blobs to send to the teacher.
- `audioplayers`: For playing teacher broadcasts (TTS) and student audio.
- `deepgram_speech_to_text` (or websocket implementation): For teacher's real-time broadcast.
- HTTP client integration: For Inworld TTS integration.

### B. Navigation & State

- Use a state management solution (Provider, Riverpod, or Bloc).
- Maintain a `Session` state: `role`, `roomCode`, `userName`, `language`.
- Authenticate via the same credentials defined in `auth.html` logic (Firebase Auth can be added for deeper security).

### C. UI Requirements (Tablet First)

- **Teacher Dashboard**: Use a 2-column layout on large screens. Left: Live Transcript (Deepgram result). Right: Tabbed view for Questions and Students.
- **Participant Tiles**: Display student names with their receiving language flag.
- **Real-time Indicators**: Use `StreamBuilder` on `mic-status` and `notif-badge` nodes.

### D. Android Permissions

The following must be declared in `AndroidManifest.xml`:

```xml
<uses-permission android:name="android.permission.RECORD_AUDIO" />
<uses-permission android:name="android.permission.INTERNET" />
<uses-permission android:name="android.permission.WAKE_LOCK" />
<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />
```

## 4. Technical Gotchas

- **Audio Feedback**: The teacher's mic should be muted locally when their own TTS is playing to avoid echo loops.
- **Wake Lock**: The app MUST keep the screen on during a session to prevent WebSocket (Deepgram) or Firebase connections from dropping.
- **Cleanups**: Ensure `approvedSpeakers` and `revokedSpeakers` nodes are cleaned up after the student handles the event to avoid stale state.
