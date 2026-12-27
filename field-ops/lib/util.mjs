import { createHash, createHmac, randomInt, timingSafeEqual } from 'node:crypto';

export const TZ = 'America/New_York';

export class UserError extends Error {
  constructor(message, status = 400, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

// `maybeDone` is true when we can't tell whether the other side acted (a timeout),
// so the caller must not simply try again.
export class ServiceError extends Error {
  constructor(service, message, { status = 0, maybeDone = false } = {}) {
    super(`${service}: ${message}`);
    this.service = service;
    this.status = status;
    this.maybeDone = maybeDone;
  }
}

export async function callService(fetchFn, service, url, options = {}) {
  let res;
  try {
    res = await fetchFn(url, { ...options, signal: AbortSignal.timeout(15000) });
  } catch (err) {
    throw new ServiceError(service, `no answer (${err.name})`, { maybeDone: true });
  }
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const detail = body?.errors?.[0]?.detail ?? body?.error?.message ?? body?.message ?? `HTTP ${res.status}`;
    throw new ServiceError(service, String(detail).slice(0, 300), { status: res.status, maybeDone: res.status >= 500 });
  }
  return body;
}

export const sha256 = (s) => createHash('sha256').update(s).digest('hex');
export const hmac = (key, data, enc = 'base64url') => createHmac('sha256', key).update(data).digest(enc);

export function safeEqual(a, b) {
  const x = createHash('sha256').update(String(a)).digest();
  const y = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(x, y);
}

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const randomId = (n) => Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

export function toE164(input) {
  const raw = String(input ?? '').trim();
  const d = raw.replace(/\D/g, '');
  if (raw.startsWith('+') && d.length >= 8 && d.length <= 15) return `+${d}`;
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d[0] === '1') return `+${d}`;
  return '';
}

export const dollars = (cents) => {
  const n = Math.abs(cents) / 100;
  const s = n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
  return `${cents < 0 ? '-' : ''}$${s}`;
};

export function toCents(value, label = 'Amount') {
  const n = Number(String(value ?? '').replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n < 0 || n > 200000 || String(value ?? '').trim() === '') {
    throw new UserError(`${label} needs to be a dollar amount.`);
  }
  return Math.round(n * 100);
}

// Wall-clock date and time in Vermont for an instant.
export function localParts(date) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).formatToParts(date).map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, hour: Number(p.hour) };
}

export const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
export const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export function isDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s ?? '')) return false;
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
export const isTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s ?? '');

export function sayWhen(when) {
  const day = new Date(`${when.date}T12:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric',
  });
  const m = minutes(when.time);
  const h = Math.floor(m / 60);
  const min = m % 60;
  return `${day} at ${h % 12 || 12}${min ? `:${String(min).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`;
}

export const sayAddress = (a) => [a.street, a.town, a.state].filter(Boolean).join(', ');
export const clean = (s, max = 200) => String(s ?? '').replace(/[\u0000-\u0008\u000b-\u001f]/g, '').trim().slice(0, max);
