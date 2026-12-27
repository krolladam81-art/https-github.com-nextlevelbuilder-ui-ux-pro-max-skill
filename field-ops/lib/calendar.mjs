// Google Calendar through a service account that the calendar is shared with.
import { createSign } from 'node:crypto';
import { callService, hhmm, localParts, minutes, sayAddress, sha256, TZ } from './util.mjs';

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

export function calendarClient({ email, privateKey, calendarId }, fetchFn, now) {
  const base = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`;
  let cached;

  async function token() {
    const t = Math.floor(now().getTime() / 1000);
    if (cached && cached.exp > t + 60) return cached.token;
    const head = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
      iss: email, scope: 'https://www.googleapis.com/auth/calendar.events', aud: 'https://oauth2.googleapis.com/token', iat: t, exp: t + 3600,
    })}`;
    const sig = createSign('RSA-SHA256').update(head).sign(privateKey.replace(/\\n/g, '\n'), 'base64url');
    const r = await callService(fetchFn, 'Google Calendar', 'https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${sig}` }),
    });
    cached = { token: r.access_token, exp: t + 3500 };
    return cached.token;
  }
  const call = async (method, url, body) => callService(fetchFn, 'Google Calendar', url, {
    method, headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  });

  // The id is derived from the job, so saving twice updates one event instead of adding a second.
  const eventId = (job) => `vj${sha256(job.id).slice(0, 30)}`;

  return {
    async save(job, link) {
      const end = Math.min(minutes(job.when.time) + job.when.minutes, 23 * 60 + 59);
      const event = {
        id: eventId(job),
        status: 'confirmed',
        summary: `${job.name}, ${job.address.town}`,
        location: [sayAddress(job.address), job.address.zip].filter(Boolean).join(' '),
        description: `${job.items}\n\nPhone: ${job.phone}\nJob ${job.number}: ${link}`,
        start: { dateTime: `${job.when.date}T${job.when.time}:00`, timeZone: TZ },
        end: { dateTime: `${job.when.date}T${hhmm(end)}:00`, timeZone: TZ },
      };
      try {
        await call('PUT', `${base}/${event.id}`, event);
      } catch (err) {
        if (err.status !== 404) throw err;
        await call('POST', base, event);
      }
    },
    async remove(job) {
      try { await call('DELETE', `${base}/${eventId(job)}`); } catch (err) {
        if (![404, 410].includes(err.status)) throw err;
      }
    },
    async busy(date, exceptJob) {
      const q = new URLSearchParams({ timeMin: `${date}T00:00:00Z`, timeMax: `${date}T23:59:59Z`, timeZone: TZ, singleEvents: 'true' });
      // Ask for a wider window than one UTC day, then keep what falls on the Vermont date.
      q.set('timeMax', new Date(Date.parse(`${date}T00:00:00Z`) + 36 * 3600e3).toISOString());
      const r = await call('GET', `${base}?${q}`);
      const mine = exceptJob && eventId(exceptJob);
      return (r.items ?? []).filter((e) => e.id !== mine && !e.id?.startsWith('vj') && e.status !== 'cancelled' && e.transparency !== 'transparent')
        .flatMap((e) => {
          if (e.start?.date) return e.start.date <= date && date < e.end.date ? [{ label: e.summary ?? 'Busy', from: 0, to: 1440, allDay: true }] : [];
          const s = localParts(new Date(e.start.dateTime));
          const f = localParts(new Date(e.end.dateTime));
          if (s.date > date || f.date < date) return [];
          return [{ label: e.summary ?? 'Busy', from: s.date < date ? 0 : minutes(s.time), to: f.date > date ? 1440 : minutes(f.time) }];
        });
    },
  };
}
