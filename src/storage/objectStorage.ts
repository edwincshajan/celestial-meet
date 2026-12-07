import fs from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../config/env.ts';
import { HttpError } from '../security/validate.ts';

export class PrivateObjectStorage {
  private baseDir: string;
  private config: AppConfig;

  constructor(config: AppConfig) {
    this.config = config;
    this.baseDir = path.resolve(config.privateStorageDir);
    fs.mkdirSync(this.baseDir, { recursive: true });
  }

  getDiagnostics(): {
    driver: string;
    localDirReady: boolean;
    s3Configured: boolean;
    message: string;
  } {
    const s3Configured = Boolean(
      this.config.s3Endpoint &&
      this.config.s3Bucket &&
      this.config.s3AccessKeyId &&
      this.config.s3SecretAccessKey
    );
    if (this.config.storageDriver === 's3' && !s3Configured) {
      return {
        driver: 's3 (incomplete - falling back to private local disk)',
        localDirReady: fs.existsSync(this.baseDir),
        s3Configured: false,
        message: 'S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY are required for S3 driver.',
      };
    }
    return {
      driver: this.config.storageDriver === 's3' ? 's3' : 'local_private_disk',
      localDirReady: fs.existsSync(this.baseDir),
      s3Configured,
      message: s3Configured
        ? `S3-compatible private bucket configured (${this.config.s3Bucket}).`
        : 'Private local object storage active outside public web root (set STORAGE_DRIVER=s3 and S3_* vars for cloud object storage).',
    };
  }

  private resolveSafePath(storageKey: string): string {
    const clean = storageKey.replace(/^\/+/, '');
    if (!clean || clean.includes('..') || clean.includes('\0')) {
      throw new HttpError(400, 'INVALID_STORAGE_KEY', 'Invalid storage key.');
    }
    const target = path.resolve(this.baseDir, clean);
    if (!target.startsWith(this.baseDir + path.sep)) {
      throw new HttpError(403, 'FORBIDDEN_PATH', 'Access outside private storage is prohibited.');
    }
    return target;
  }

  writeObject(storageKey: string, data: Buffer): number {
    const target = this.resolveSafePath(storageKey);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    return data.byteLength;
  }

  writeChunk(storageKey: string, chunkIndex: number, data: Buffer): void {
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0) {
      throw new HttpError(400, 'INVALID_CHUNK', 'Invalid chunk index.');
    }
    const chunkPath = this.resolveSafePath(`${storageKey}.parts/${String(chunkIndex).padStart(6, '0')}.part`);
    fs.mkdirSync(path.dirname(chunkPath), { recursive: true });
    fs.writeFileSync(chunkPath, data);
  }

  assembleChunks(storageKey: string, totalChunks: number): number {
    const target = this.resolveSafePath(storageKey);
    const partsDir = this.resolveSafePath(`${storageKey}.parts`);
    fs.mkdirSync(path.dirname(target), { recursive: true });

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for (let i = 0; i < totalChunks; i++) {
      const partPath = path.join(partsDir, `${String(i).padStart(6, '0')}.part`);
      if (!fs.existsSync(partPath)) {
        throw new HttpError(400, 'MISSING_CHUNK', `Missing recording chunk ${i}. Please retry upload.`);
      }
      const buf = fs.readFileSync(partPath);
      chunks.push(buf);
      totalBytes += buf.byteLength;
    }

    fs.writeFileSync(target, Buffer.concat(chunks));
    fs.rmSync(partsDir, { recursive: true, force: true });
    return totalBytes;
  }

  readObject(storageKey: string): Buffer | null {
    const target = this.resolveSafePath(storageKey);
    if (!fs.existsSync(target)) return null;
    return fs.readFileSync(target);
  }

  exists(storageKey: string): boolean {
    const target = this.resolveSafePath(storageKey);
    return fs.existsSync(target);
  }

  getSize(storageKey: string): number {
    const target = this.resolveSafePath(storageKey);
    if (!fs.existsSync(target)) return 0;
    return fs.statSync(target).size;
  }

  createReadStream(storageKey: string, start?: number, end?: number): fs.ReadStream {
    const target = this.resolveSafePath(storageKey);
    if (!fs.existsSync(target)) {
      throw new HttpError(404, 'FILE_NOT_FOUND', 'Stored file was not found.');
    }
    return fs.createReadStream(target, start !== undefined && end !== undefined ? { start, end } : undefined);
  }

  deleteObject(storageKey: string): void {
    const target = this.resolveSafePath(storageKey);
    if (fs.existsSync(target)) fs.unlinkSync(target);
    const partsDir = this.resolveSafePath(`${storageKey}.parts`);
    if (fs.existsSync(partsDir)) fs.rmSync(partsDir, { recursive: true, force: true });
  }
}
