// Quo (formerly OpenPhone), API version 2026-03-30.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { callService } from './util.mjs';

export function quoClient({ apiKey, from }, fetchFn) {
  return {
    async sendText(to, content) {
      const r = await callService(fetchFn, 'Quo', 'https://api.quo.com/messages', {
        method: 'POST',
        headers: { Authorization: apiKey, 'Quo-Api-Version': '2026-03-30', 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [to], content }),
      });
      return r?.data?.id ?? null;
    },
  };
}

export function validQuoSignature(headers, rawBody, secret, nowMs) {
  const id = headers.get('webhook-id');
  const ts = headers.get('webhook-timestamp');
  const sigs = headers.get('webhook-signature');
  if (!secret || !id || !ts || !sigs) return false;
  if (!(Math.abs(nowMs / 1000 - Number(ts)) <= 300)) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  if (!key.length) return false;
  const want = createHmac('sha256', key).update(`${id}.${ts}.${rawBody}`).digest();
  return sigs.split(' ').some((entry) => {
    const [v, value] = entry.split(',');
    const got = Buffer.from(value ?? '', 'base64');
    return v === 'v1' && got.length === want.length && timingSafeEqual(got, want);
  });
}

export function externalPhone(event) {
  const c = event.data?.context ?? {};
  const list = c.participants?.external ?? [];
  const first = list[0];
  const v = typeof first === 'string' ? first : first?.phoneNumber ?? first?.identifier;
  const sender = typeof c.sender === 'string' ? c.sender : c.sender?.phoneNumber ?? c.sender?.identifier;
  return v ?? sender ?? event.data?.resource?.from ?? '';
}

export function transcriptText(dialogue, customerPhone) {
  return (dialogue ?? [])
    .map((d) => `${d.userId ? 'Vermont Junk' : d.identifier === customerPhone || !d.identifier ? 'Customer' : 'Vermont Junk'}: ${d.content}`)
    .join('\n')
    .slice(0, 60000);
}
