import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config/env.ts';
import { closeDb, getDb } from './db/client.ts';
import { runMigrations, seedAttendanceSamples, seedDigitalNotesSamples, seedSampleData } from './db/migrate.ts';
import { handleAdminRoutes } from './routes/adminRoutes.ts';
import { handleAttendanceRoutes } from './routes/attendanceRoutes.ts';
import { handleAuthRoutes } from './routes/authRoutes.ts';
import { handleCalendarRoutes } from './routes/calendarRoutes.ts';
import { handleExamsRoutes } from './routes/examsRoutes.ts';
import { sendError } from './routes/httpUtils.ts';
import { handleLibraryRoutes } from './routes/libraryRoutes.ts';
import { handleMeetingsRoutes } from './routes/meetingsRoutes.ts';
import { handleRecordingsRoutes } from './routes/recordingsRoutes.ts';
import { handleSuiteRoutes } from './routes/suiteRoutes.ts';
import { getAuthSession, verifyCsrf } from './security/auth.ts';
import { publicRateLimiter } from './security/rateLimit.ts';
import { HttpError } from './security/validate.ts';
import { PrivateObjectStorage } from './storage/objectStorage.ts';
import { renderAppShell } from './views/shell.ts';
import { SignalingHub } from './ws/signaling.ts';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.ico': 'image/x-icon',
};

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none">
  <rect width="32" height="32" rx="8" fill="#0B0B0F"/>
  <ellipse cx="16" cy="16" rx="12.2" ry="6.2" transform="rotate(42 16 16)" stroke="#D62828" stroke-width="2.6"/>
  <ellipse cx="16" cy="16" rx="12.2" ry="6.2" transform="rotate(-42 16 16)" stroke="#155EEF" stroke-width="2.6"/>
  <circle cx="16" cy="16" r="2.7" fill="#FFFFFF"/>
</svg>`;

export function createCelestialServer(overrideConfig?: Partial<ReturnType<typeof loadConfig>>) {
  const config = { ...loadConfig(), ...overrideConfig };
  const db = getDb(config.databasePath);
  runMigrations(db);
  seedSampleData(db);
  seedDigitalNotesSamples(db);
  seedAttendanceSamples(db);

  const storage = new PrivateObjectStorage(config);
  const signalingHub = new SignalingHub(db, config);
  const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');

  const server = http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || `${config.host}:${config.port}`;
      const url = new URL(req.url || '/', `http://${host}`);

      // Security headers on all responses
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss:; manifest-src 'self'; worker-src 'self'; frame-ancestors 'self';"
      );

      if (url.pathname === '/favicon.svg') {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' });
        res.end(FAVICON_SVG);
        return;
      }

      if (url.pathname === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ status: 'ok', service: 'celestial-meet', timestamp: new Date().toISOString() }));
        return;
      }

      if (url.pathname === '/api/mobile/connect-info' && req.method === 'GET') {
        const forwardedProto = typeof req.headers['x-forwarded-proto'] === 'string'
          ? req.headers['x-forwarded-proto'].split(',')[0].trim()
          : '';
        const hostHdr = req.headers.host || '';
        const isPublicDomain = forwardedProto === 'https' || config.nodeEnv === 'production' || Boolean(hostHdr && !/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(hostHdr) && !/^\d+\.\d+\.\d+\.\d+(:\d+)?$/.test(hostHdr));
        const lanIps = isPublicDomain
          ? []
          : Object.values(os.networkInterfaces())
              .flat()
              .filter((iface): iface is os.NetworkInterfaceInfo => Boolean(iface && iface.family === 'IPv4' && !iface.internal && !iface.address.startsWith('169.254.')))
              .map((iface) => iface.address);
        const lanOrigins = lanIps.map((ip) => `http://${ip}:${config.port}`);
        const requestOrigin = hostHdr ? `${forwardedProto === 'https' ? 'https' : 'http'}://${hostHdr}` : config.appOrigin;
        const primaryPhoneOrigin = isPublicDomain ? requestOrigin : (lanOrigins[0] || requestOrigin);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({
          lanOrigins,
          primaryPhoneOrigin,
          listeningHost: config.host,
          port: config.port,
          publicDomain: isPublicDomain,
          lanAccessible: config.host === '0.0.0.0' || config.host === '::' || config.host === '::0',
        }));
        return;
      }

      if (url.pathname === '/api/mobile/ios-profile.mobileconfig' && req.method === 'GET') {
        const reqOrigin = url.searchParams.get('origin') || '';
        let targetOrigin = '';
        if (reqOrigin) {
          try {
            const parsed = new URL(reqOrigin);
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') targetOrigin = parsed.origin;
          } catch { /* ignore invalid origin */ }
        }
        if (!targetOrigin) {
          const forwardedProto = typeof req.headers['x-forwarded-proto'] === 'string'
            ? req.headers['x-forwarded-proto'].split(',')[0].trim()
            : '';
          const proto = forwardedProto === 'https' || config.nodeEnv === 'production' ? 'https' : 'http';
          const lanIp = Object.values(os.networkInterfaces())
            .flat()
            .find((iface) => Boolean(iface && iface.family === 'IPv4' && !iface.internal && !iface.address.startsWith('169.254.')));
          targetOrigin = req.headers.host
            ? `${proto}://${req.headers.host}`
            : (lanIp ? `http://${lanIp.address}:${config.port}` : config.appOrigin);
        }
        const safeLaunchUrl = `${targetOrigin}/?source=ios-webclip`
          .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const iconPath = path.join(publicDir, 'icons', 'apple-touch-icon.png');
        const iconB64 = fs.existsSync(iconPath) ? fs.readFileSync(iconPath).toString('base64') : '';
        const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <array>
    <dict>
      <key>FullScreen</key>
      <true/>
      <key>IgnoreManifestScope</key>
      <true/>
      <key>IsRemovable</key>
      <true/>
      <key>Label</key>
      <string>Celestial Meet</string>
      <key>PayloadDescription</key>
      <string>Launches Celestial Meet full-screen from your iPhone or iPad Home Screen.</string>
      <key>PayloadDisplayName</key>
      <string>Celestial Meet</string>
      <key>PayloadIdentifier</key>
      <string>edu.celestialmeet.webclip</string>
      <key>PayloadType</key>
      <string>com.apple.webClip.managed</string>
      <key>PayloadUUID</key>
      <string>9B47E962-4C61-428D-9C1E-2C0F19D8A201</string>
      <key>PayloadVersion</key>
      <integer>1</integer>
      <key>Precomposed</key>
      <true/>
      <key>URL</key>
      <string>${safeLaunchUrl}</string>
      ${iconB64 ? `<key>Icon</key><data>${iconB64}</data>` : ''}
    </dict>
  </array>
  <key>PayloadDescription</key>
  <string>Install Celestial Meet shortcut icon on your iPhone or iPad Home Screen.</string>
  <key>PayloadDisplayName</key>
  <string>Celestial Meet</string>
  <key>PayloadIdentifier</key>
  <string>edu.celestialmeet.profile</string>
  <key>PayloadOrganization</key>
  <string>Celestial Meet</string>
  <key>PayloadRemovalDisallowed</key>
  <false/>
  <key>PayloadType</key>
  <string>Configuration</string>
  <key>PayloadUUID</key>
  <string>4A2D1E08-89E4-4F55-9D3E-66A4A2E8A100</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
</dict>
</plist>`;
        res.writeHead(200, {
          'Content-Type': 'application/x-apple-aspen-config',
          'Content-Disposition': 'inline; filename="Celestial-Meet.mobileconfig"',
          'Cache-Control': 'no-store',
        });
        res.end(plist);
        return;
      }

      // API Routes
      if (url.pathname.startsWith('/api/')) {
        const session = getAuthSession(db, req);
        if (url.pathname !== '/api/auth/oauth/apple/callback') {
          verifyCsrf(session, req);
        }

        if (await handleAuthRoutes(req, res, url, db, config)) return;
        if (await handleMeetingsRoutes(
        req,
        res,
        url,
        db,
        config,
        (mId, ev) => signalingHub.broadcastToMeeting(mId, ev),
        (topic, ev) => signalingHub.broadcastToTopic(topic, ev)
      )) return;
        if (await handleAttendanceRoutes(req, res, url, db, (mId, ev) => signalingHub.broadcastToMeeting(mId, ev))) return;
        if (await handleRecordingsRoutes(req, res, url, db, storage)) return;
        if (await handleExamsRoutes(req, res, url, db)) return;
        if (await handleCalendarRoutes(req, res, url, db)) return;
        if (await handleLibraryRoutes(req, res, url, db, storage)) return;
        if (await handleSuiteRoutes(req, res, url, db, storage, (t, ev) => signalingHub.broadcastToTopic(t, ev))) return;
        if (await handleAdminRoutes(req, res, url, db, config, storage)) return;

        throw new HttpError(404, 'API_NOT_FOUND', `No API endpoint matches ${req.method} ${url.pathname}`);
      }

      // Static files in public/
      const cleanRel = path.posix.normalize(url.pathname).replace(/^\/+/, '');
      if (cleanRel && !cleanRel.includes('..')) {
        const candidate = path.resolve(publicDir, cleanRel);
        if (candidate.startsWith(publicDir + path.sep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          const ext = path.extname(candidate).toLowerCase();
          const noCache = ext === '.css' || ext === '.js' || ext === '.webmanifest' || ext === '.png' || url.pathname === '/sw.js';
          const headers: Record<string, string> = {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Cache-Control': noCache ? 'no-cache' : 'public, max-age=3600',
          };
          if (url.pathname === '/sw.js') {
            headers['Service-Worker-Allowed'] = '/';
          }
          res.writeHead(200, headers);
          fs.createReadStream(candidate).pipe(res);
          return;
        }
      }

      // SSR App Shell for all frontend routes
      const session = getAuthSession(db, req);
      const ssrOrigin = req.headers.host
        ? `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host}`
        : config.appOrigin;
      const html = renderAppShell({
        title: 'Celestial Meet',
        session,
        routePath: url.pathname + url.search,
        origin: ssrOrigin,
      });
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(html);
    } catch (err) {
      sendError(res, err);
    }
  });

  server.on('upgrade', (req, socket, head) => {
    signalingHub.handleUpgrade(req, socket, head);
  });

  const cleanupInterval = setInterval(() => {
    publicRateLimiter.cleanup();
  }, 60_000);
  cleanupInterval.unref();

  return { server, config, db, storage, signalingHub };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { server, config } = createCelestialServer();
  server.listen(config.port, config.host, () => {
    console.log(`Celestial Meet listening on http://${config.host}:${config.port}`);
  });

  const shutdown = () => {
    server.close(() => {
      closeDb();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
