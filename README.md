# Celestial Meet

**Tagline:** *Connect. Learn. Achieve.*

Celestial Meet is a unified, full-stack virtual meetings, secure online examination, academic scheduling, and digital learning platform built with TypeScript, SQLite (`node:sqlite` / relational SQL migrations), WebSocket signaling, WebRTC media transport, and private object storage.

---

## Key Modules Implemented

1. **Public Landing Page (`/`)** — Loads without authentication; includes Navigation (*Platform*, *Security*, *Product Preview*, *Sign In*), Hero CTAs (*Create a meeting*, *Explore the platform*), feature sections, interactive module cards, security disclosures, and Help/Privacy/Terms modals.
2. **Live Meetings & Recording (`/app/meetings`, `/app/room/:id`, `/join/:token`)**
   - Pre-permission camera & microphone warning before `getUserMedia()`.
   - WebRTC peer negotiation over RFC 6455 WebSocket signaling (`/ws/signaling`).
   - Waiting room before host starts or admits participants; host mute/remove/end controls.
   - Cryptographic invite tokens (`crypto.randomBytes(32)`) stored only as **SHA-256 hashes** in `invite_tokens`, with configurable expiry, max uses, guest restriction, and revocation.
   - Consent-first meeting recording with visible `#D62828` **REC** indicator, chunked resumable upload (`init` / `chunk` / `complete`), private object storage streaming, and clearly labeled browser-based recording fallback when an external SFU egress worker is not configured.
3. **Secure Online Exams (`/app/exams`, `/app/exam-take/:attemptId`)**
   - Exam.net-style student key lookup (`CM-401SEC`, `CM-102PRAC`) and distraction-free workspace with built-in **Scratchpad** and **Calculator**.
   - Server-created attempts with server-side expiration, duplicate-attempt prevention inside SQLite transactions, autosave, objective server-side grading, focus/fullscreen/offline audit events, manual grading, and optional identity verification review.
   - Transparent disclosure that browser focus/fullscreen controls act as deterrents and cannot guarantee a tamper-proof device.
4. **Calendar & Scheduling (`/app/calendar`)** — Month, Week, and Agenda views, time zone selector, recurring events (`daily`, `weekly`, `monthly`), reminders, and direct room/exam links.
5. **Digital Library (`/app/library`)** — Searchable books, guides, courses, and materials with category filters, bookmarks, reading progress tracking, private file uploads, and clear `Sample Content` labels.
6. **Connected Suite Modules** — **Chat**, **Mail**, **Scheduler** (atomic booking -> meeting + calendar event), **Whiteboard** (live canvas + PNG export), **Clips**, **Video Management**, **Rooms**, **Visitor Management**, and **Admin Console**.

---

## Demo Accounts

Seeded automatically during initial migration (`src/db/migrate.ts`):

| Role | Email | Password |
| :--- | :--- | :--- |
| **Learner** | `learner@celestialmeet.edu` | `LearnerPass!2026` |
| **Instructor** | `instructor@celestialmeet.edu` | `InstructorPass!2026` |
| **Administrator** | `admin@celestialmeet.edu` | `AdminPass!2026` |

Sample Guest Invite URL: `/join/demo-invite-cs301`

---

## Setup & Local Run

Requires **Node.js 22.13+ / 24+** (uses built-in TypeScript type stripping and `node:sqlite` with zero external runtime dependencies).

1. **Copy environment template:**
   ```bash
   cp .env.example .env
   ```
2. **Run database migrations & seed sample data:**
   ```bash
   npm run migrate
   ```
3. **Start the server:**
   ```bash
   npm start
   ```
4. **Open in browser:**
   `http://localhost:3400`
5. **Run automated test suite:**
   ```bash
   npm test
   ```

---

## Required Environment Variables

| Variable | Description | Default (Dev) |
| :--- | :--- | :--- |
| `PORT` | HTTP/WebSocket listening port | `3400` |
| `HOST` | Bind address (`0.0.0.0` in containers) | `127.0.0.1` |
| `NODE_ENV` | `development` or `production` | `development` |
| `SESSION_SECRET` | **Required in production** (32+ chars) | Dev fallback only |
| `DATABASE_PATH` | SQLite database file path | `./data/celestial-meet.sqlite` |
| `STORAGE_DRIVER` | `local` (private disk) or `s3` | `local` |
| `PRIVATE_STORAGE_DIR` | Private directory outside `public/` | `./storage/private` |
| `STUN_URL` | STUN server URL for WebRTC ICE | `stun:stun.l.google.com:19302` |
| `TURN_URL` | TURN relay URL for restrictive NATs | *(optional)* |
| `TURN_SHARED_SECRET` | HMAC secret for ephemeral TURN credentials | *(optional)* |
| `SFU_PROVIDER` | External SFU (`none`, `livekit`, `mediasoup`) | `none` |
| `SFU_URL` / `SFU_API_KEY` / `SFU_API_SECRET` | Credentials for large-room SFU & server egress | *(optional)* |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth 2.0 / OIDC credentials | *(optional)* |
| `APPLE_CLIENT_ID` / `APPLE_TEAM_ID` / `APPLE_KEY_ID` / `APPLE_PRIVATE_KEY` | Sign in with Apple OIDC credentials | *(optional)* |

> **Honest Infrastructure Note:** Without `TURN_*` and `SFU_*` credentials configured, live meetings operate in STUN-assisted WebRTC P2P mesh mode (recommended up to 6 participants) and recording uses the clearly labeled browser-based `MediaRecorder` fallback.

---

## Deployment Steps

1. Set `NODE_ENV=production` and generate a strong `SESSION_SECRET`.
2. Mount persistent volumes for `DATABASE_PATH` (`/data`) and `PRIVATE_STORAGE_DIR` (`/storage/private`), or configure `STORAGE_DRIVER=s3` with private bucket credentials.
3. Configure HTTPS/WSS termination (e.g., Nginx, Caddy, or cloud load balancer) in front of port `3400` so `getUserMedia`, `getDisplayMedia`, and `Secure` cookies operate properly.
4. Configure a TURN server (e.g., `coturn`) via `TURN_URL` and `TURN_SHARED_SECRET` and an SFU for >6-participant classrooms.
5. Build and run with Docker:
   ```bash
   docker build -t celestial-meet .
   docker run -p 3400:3400 -e NODE_ENV=production -e SESSION_SECRET=<secret> -e HOST=0.0.0.0 celestial-meet
   ```
