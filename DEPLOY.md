# Deploying Celestial Meet

Celestial Meet runs as a single Node.js (22.13+ / 24+) container with built-in SQLite (`node:sqlite`), RFC 6455 WebSockets, and private local file storage. **Use HTTPS in production** so browser camera/mic permissions (`WebRTC`) and iOS/Android PWA installation work across phones and laptops.

All persistent data (SQLite DB + private uploads) stores cleanly under `/app/data`.

---

## Option 1 — Render (100% Free Blueprint via `render.yaml`, No Card Required)
1. Push this repository to a free GitHub account.
2. In Render Dashboard (`https://dashboard.render.com`), choose **New → Blueprint** and connect this GitHub repo.
3. Render automatically reads `render.yaml` (`plan: free`), builds the Docker container, generates `SESSION_SECRET`, verifies `/api/health`, and gives you a live public `https://<app>.onrender.com` URL for both the website and iOS/Android PWA installation.
*(Note: Free tier container data resets to the seeded demo accounts/content on sleep or redeploy; upgrade to Render `starter` + uncomment `disk:` in `render.yaml` for permanent SQLite/file persistence.)*

---

## Option 2 — Fly.io (`fly.toml`)
```bash
# Install flyctl, authenticate, create volume, and deploy
fly auth login
fly volumes create celestial_data --region sin --size 1
fly secrets set SESSION_SECRET="$(openssl rand -hex 32)"
fly deploy
```
*(Update `app = "..."` and `primary_region` in `fly.toml` to your chosen globally unique app name and region.)*

---

## Option 3 — Railway (`railway.toml`)
1. Push this repository to GitHub and create a new Railway project from the repo (`railway.toml` configures Docker + `/api/health`).
2. Attach a Railway **Volume** mounted at `/app/data`.
3. Set `NODE_ENV=production`, `DATABASE_PATH=/app/data/celestial-meet.sqlite`, `PRIVATE_STORAGE_DIR=/app/data/private`, and `SESSION_SECRET` (64-char random hex).

---

## Option 4 — VPS / Cloud VM with Automatic HTTPS (`docker-compose.yml` + `Caddyfile`)
1. Point your domain's DNS `A` record (for example `meet.yourdomain.com`) to your Linux server.
2. Create `.env` on the server with:
   ```env
   CELESTIAL_DOMAIN=meet.yourdomain.com
   APP_ORIGIN=https://meet.yourdomain.com
   SESSION_SECRET=<64-char random hex from: openssl rand -hex 32>
   ```
3. Run:
   ```bash
   docker compose up -d --build
   ```
   Caddy automatically provisions and renews Let's Encrypt TLS certificates and forwards WebSocket + HTTP traffic to Celestial Meet on port `3400`.
