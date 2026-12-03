import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

function loadDotEnvIfPresent(rootDir: string): void {
  if (process.env.NODE_ENV === 'test' || process.argv.includes('--test')) return;
  const envPath = path.resolve(rootDir, '.env');
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    if (!/^[A-Z0-9_]+$/.test(key) || process.env[key] !== undefined) continue;
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

export function persistEnvUpdates(updates: Record<string, string | undefined>, rootDir = process.cwd()): void {
  if (process.env.NODE_ENV === 'test' || process.argv.includes('--test')) return;
  const envPath = path.resolve(rootDir, '.env');
  const existingLines = fs.existsSync(envPath)
    ? fs.readFileSync(envPath, 'utf8').split(/\r?\n/)
    : ['# Celestial Meet Runtime Environment'];
  const remaining = new Map<string, string | undefined>(Object.entries(updates));
  const outLines: string[] = [];

  for (const line of existingLines) {
    const trimmed = line.trim();
    const eqIdx = trimmed.indexOf('=');
    if (!trimmed || trimmed.startsWith('#') || eqIdx <= 0) {
      outLines.push(line);
      continue;
    }
    const key = trimmed.slice(0, eqIdx).trim();
    if (!remaining.has(key)) {
      outLines.push(line);
      continue;
    }
    const nextVal = remaining.get(key);
    remaining.delete(key);
    if (nextVal !== undefined && nextVal !== '') {
      const encoded = nextVal.includes('\n') ? `"${nextVal.replace(/\n/g, '\\n')}"` : nextVal;
      outLines.push(`${key}=${encoded}`);
      process.env[key] = nextVal;
    } else {
      delete process.env[key];
    }
  }

  for (const [key, nextVal] of remaining.entries()) {
    if (nextVal !== undefined && nextVal !== '') {
      const encoded = nextVal.includes('\n') ? `"${nextVal.replace(/\n/g, '\\n')}"` : nextVal;
      outLines.push(`${key}=${encoded}`);
      process.env[key] = nextVal;
    } else {
      delete process.env[key];
    }
  }

  fs.writeFileSync(envPath, `${outLines.filter((l, i, arr) => i < arr.length - 1 || l !== '').join('\n')}\n`, { mode: 0o600 });
}

export interface AppConfig {
  port: number;
  host: string;
  appOrigin: string;
  nodeEnv: string;
  sessionSecret: string;
  databasePath: string;
  storageDriver: 'local' | 's3';
  privateStorageDir: string;
  s3Endpoint?: string;
  s3Bucket?: string;
  s3Region?: string;
  s3AccessKeyId?: string;
  s3SecretAccessKey?: string;
  stunUrl: string;
  turnUrl?: string;
  turnUsername?: string;
  turnCredential?: string;
  turnSharedSecret?: string;
  sfuProvider: string;
  sfuUrl?: string;
  sfuApiKey?: string;
  sfuApiSecret?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  googleRedirectUri?: string;
  appleClientId?: string;
  appleTeamId?: string;
  appleKeyId?: string;
  applePrivateKey?: string;
  appleRedirectUri?: string;
}

const fallbackDevSecret = crypto.createHash('sha256').update('celestial-meet-dev-secret-local-only').digest('hex');

export function loadConfig(): AppConfig {
  const rootDir = process.cwd();
  loadDotEnvIfPresent(rootDir);
  const nodeEnv = process.env.NODE_ENV || 'development';
  const sessionSecret = process.env.SESSION_SECRET || (nodeEnv === 'production' ? '' : fallbackDevSecret);
  if (nodeEnv === 'production' && (!sessionSecret || sessionSecret.length < 32)) {
    throw new Error('SESSION_SECRET must be configured with at least 32 characters in production.');
  }

  const port = Number.parseInt(process.env.PORT || '3400', 10);
  return {
    port: Number.isFinite(port) ? port : 3400,
    host: process.env.HOST || '127.0.0.1',
    appOrigin: process.env.APP_ORIGIN || `http://localhost:${Number.isFinite(port) ? port : 3400}`,
    nodeEnv,
    sessionSecret,
    databasePath: path.resolve(rootDir, process.env.DATABASE_PATH || './data/celestial-meet.sqlite'),
    storageDriver: process.env.STORAGE_DRIVER === 's3' ? 's3' : 'local',
    privateStorageDir: path.resolve(rootDir, process.env.PRIVATE_STORAGE_DIR || './storage/private'),
    s3Endpoint: process.env.S3_ENDPOINT || undefined,
    s3Bucket: process.env.S3_BUCKET || undefined,
    s3Region: process.env.S3_REGION || undefined,
    s3AccessKeyId: process.env.S3_ACCESS_KEY_ID || undefined,
    s3SecretAccessKey: process.env.S3_SECRET_ACCESS_KEY || undefined,
    stunUrl: process.env.STUN_URL || 'stun:stun.l.google.com:19302',
    turnUrl: process.env.TURN_URL || undefined,
    turnUsername: process.env.TURN_USERNAME || undefined,
    turnCredential: process.env.TURN_CREDENTIAL || undefined,
    turnSharedSecret: process.env.TURN_SHARED_SECRET || undefined,
    sfuProvider: process.env.SFU_PROVIDER || 'none',
    sfuUrl: process.env.SFU_URL || undefined,
    sfuApiKey: process.env.SFU_API_KEY || undefined,
    sfuApiSecret: process.env.SFU_API_SECRET || undefined,
    googleClientId: process.env.GOOGLE_CLIENT_ID || undefined,
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || undefined,
    googleRedirectUri: process.env.GOOGLE_REDIRECT_URI || undefined,
    appleClientId: process.env.APPLE_CLIENT_ID || undefined,
    appleTeamId: process.env.APPLE_TEAM_ID || undefined,
    appleKeyId: process.env.APPLE_KEY_ID || undefined,
    applePrivateKey: process.env.APPLE_PRIVATE_KEY ? process.env.APPLE_PRIVATE_KEY.replace(/\\n/g, '\n') : undefined,
    appleRedirectUri: process.env.APPLE_REDIRECT_URI || undefined,
  };
}
