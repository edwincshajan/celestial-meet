import { HttpError } from './validate.ts';

interface Bucket {
  count: number;
  resetAt: number;
}

export class RateLimiter {
  private buckets = new Map<string, Bucket>();

  check(key: string, maxRequests: number, windowMs: number): { remaining: number; resetAt: number } {
    const now = Date.now();
    const existing = this.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      const next: Bucket = { count: 1, resetAt: now + windowMs };
      this.buckets.set(key, next);
      return { remaining: maxRequests - 1, resetAt: next.resetAt };
    }
    if (existing.count >= maxRequests) {
      throw new HttpError(429, 'RATE_LIMITED', 'Too many requests. Please wait a moment and try again.', {
        retryAfterSeconds: Math.ceil((existing.resetAt - now) / 1000),
      });
    }
    existing.count += 1;
    return { remaining: maxRequests - existing.count, resetAt: existing.resetAt };
  }

  cleanup(): void {
    const now = Date.now();
    for (const [k, b] of this.buckets.entries()) {
      if (b.resetAt <= now) this.buckets.delete(k);
    }
  }
}

export const publicRateLimiter = new RateLimiter();
