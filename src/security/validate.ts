export class HttpError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function requireString(val: unknown, field: string, opts: { min?: number; max?: number; pattern?: RegExp } = {}): string {
  if (typeof val !== 'string') {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be a string.`);
  }
  const trimmed = val.trim();
  const min = opts.min ?? 1;
  const max = opts.max ?? 4000;
  if (trimmed.length < min || trimmed.length > max) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be between ${min} and ${max} characters.`);
  }
  if (opts.pattern && !opts.pattern.test(trimmed)) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} has an invalid format.`);
  }
  return trimmed;
}

export function optionalString(val: unknown, field: string, max = 4000): string {
  if (val === undefined || val === null) return '';
  if (typeof val !== 'string') {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be a string.`);
  }
  const trimmed = val.trim();
  if (trimmed.length > max) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} cannot exceed ${max} characters.`);
  }
  return trimmed;
}

export function requireEmail(val: unknown, field = 'email'): string {
  const s = requireString(val, field, { min: 5, max: 200 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be a valid email address.`);
  }
  return s;
}

export function requireEnum<T extends string>(val: unknown, field: string, allowed: readonly T[]): T {
  if (typeof val !== 'string' || !allowed.includes(val as T)) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be one of: ${allowed.join(', ')}.`);
  }
  return val as T;
}

export function requireInt(val: unknown, field: string, min: number, max: number): number {
  const num = typeof val === 'number' ? val : typeof val === 'string' ? Number.parseInt(val, 10) : Number.NaN;
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be an integer between ${min} and ${max}.`);
  }
  return num;
}

export function requireNumber(val: unknown, field: string, min: number, max: number): number {
  const num = typeof val === 'number' ? val : typeof val === 'string' ? Number.parseFloat(val) : Number.NaN;
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be a number between ${min} and ${max}.`);
  }
  return num;
}

export function optionalBool(val: unknown, defaultVal = false): boolean {
  if (val === undefined || val === null) return defaultVal;
  if (typeof val === 'boolean') return val;
  if (val === 1 || val === 'true') return true;
  if (val === 0 || val === 'false') return false;
  return defaultVal;
}

export function requireIsoDate(val: unknown, field: string): string {
  const str = requireString(val, field, { min: 10, max: 64 });
  const parsed = Date.parse(str);
  if (Number.isNaN(parsed)) {
    throw new HttpError(400, 'VALIDATION_ERROR', `${field} must be a valid ISO date/time.`);
  }
  return new Date(parsed).toISOString();
}
