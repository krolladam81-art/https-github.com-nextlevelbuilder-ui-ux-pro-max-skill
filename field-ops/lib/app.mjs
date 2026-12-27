// One request handler, used by the Netlify functions, the demo and the tests.
import { calendarClient } from './calendar.mjs';
import { jobs } from './jobs.mjs';
import { externalPhone, quoClient, transcriptText, validQuoSignature } from './quo.mjs';
import { squareClient, validSquareSignature } from './square.mjs';
import * as terms from './terms.mjs';
import { hmac, safeEqual, sha256, UserError } from './util.mjs';

const DAY = 86400;

export function contextFromEnv(env, { store, fetchFn = fetch, now = () => new Date(), extract = null }) {
  return {
    store, now, extract,
    siteUrl: (env.SITE_URL || env.URL || '').replace(/\/$/, ''),
    depositCents: 20000,
    officePassword: env.OFFICE_PASSWORD, sessionSecret: env.SESSION_SECRET,
    quoSecret: env.QUO_WEBHOOK_SECRET, squareKey: env.SQUARE_WEBHOOK_KEY,
    quo: env.QUO_API_KEY && env.QUO_PHONE_ID ? quoClient({ apiKey: env.QUO_API_KEY, from: env.QUO_PHONE_ID }, fetchFn) : null,
    square: env.SQUARE_TOKEN && env.SQUARE_LOCATION_ID
      ? squareClient({ token: env.SQUARE_TOKEN, locationId: env.SQUARE_LOCATION_ID, base: env.SQUARE_BASE || undefined }, fetchFn) : null,
    calendar: env.GOOGLE_CLIENT_EMAIL && env.GOOGLE_PRIVATE_KEY && env.GOOGLE_CALENDAR_ID
      ? calendarClient({ email: env.GOOGLE_CLIENT_EMAIL, privateKey: env.GOOGLE_PRIVATE_KEY, calendarId: env.GOOGLE_CALENDAR_ID }, fetchFn, now) : null,
  };
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

export function createApp(ctx) {
  const J = jobs(ctx);

  // Changing the office password signs everyone out.
  const sign = (exp) => hmac(ctx.sessionSecret, `${exp}.${sha256(ctx.officePassword)}`);
  function signedIn(req) {
    if (!ctx.officePassword || !ctx.sessionSecret) return false;
    const m = /(?:^|;\s*)vj=(\d+)\.([\w-]+)/.exec(req.headers.get('cookie') ?? '');
    return Boolean(m) && Number(m[1]) > ctx.now().getTime() / 1000 && safeEqual(m[2], sign(m[1]));
  }

  async function login(body, ip) {
    if (!ctx.officePassword || !ctx.sessionSecret) throw new UserError('The office password has not been set up yet.', 503);
    const key = `login/${sha256(ip).slice(0, 20)}`;
    const t = Math.floor(ctx.now().getTime() / 1000);
    const cur = (await ctx.store.get(key))?.data;
    const tries = cur && cur.until > t ? cur : { n: 0, until: t + 900 };
    if (tries.n >= 8) throw new UserError('Too many tries. Wait 15 minutes.', 429);
    await ctx.store.set(key, { n: tries.n + 1, until: tries.until });
    if (!safeEqual(body.password ?? '', ctx.officePassword)) throw new UserError('That password is not right.', 401);
    await ctx.store.del(key);
    const exp = t + 30 * DAY;
    return json({ ok: true }, 200, { 'Set-Cookie': `vj=${exp}.${sign(exp)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${30 * DAY}` });
  }

  // Runs each notice once. If the work fails, the claim is released so a retry can run it.
  async function once(key, fn) {
    if (!(await ctx.store.set(key, { at: ctx.now().toISOString() }, { onlyIfNew: true }))) return;
    try { await fn(); } catch (err) { await ctx.store.del(key); throw err; }
  }

  async function quoHook(req) {
    const raw = await req.text();
    if (!validQuoSignature(req.headers, raw, ctx.quoSecret, ctx.now().getTime())) return json({ error: 'bad signature' }, 401);
    const e = JSON.parse(raw);
    const r = e.data?.resource ?? {};
    const phone = externalPhone(e);
    const at = new Date(r.createdAt ?? e.createdAt ?? ctx.now()).toISOString();
    if (e.type === 'call.transcript.completed' && r.dialogue?.length) {
      const callId = r.callId ?? r.id;
      await once(`seen/call-${callId}`, () => J.fromConversation({ phone, kind: 'call', text: transcriptText(r.dialogue, phone), at, sourceId: callId }));
    } else if (e.type === 'call.missed') {
      await once(`seen/missed-${r.id}`, () => J.fromConversation({ phone, kind: 'missed call', text: '', at, sourceId: r.id }));
    } else if (e.type === 'message.received' && r.text) {
      await once(`seen/msg-${r.id}`, () => J.fromConversation({ phone, kind: 'text', text: r.text, at, sourceId: r.id }));
    }
    return json({ ok: true });
  }

  async function squareHook(req) {
    const raw = await req.text();
    if (!validSquareSignature(req.headers.get('x-square-hmacsha256-signature'), raw, ctx.squareKey, `${ctx.siteUrl}/api/square-hook`)) return json({ error: 'bad signature' }, 401);
    const orderId = JSON.parse(raw).data?.object?.payment?.order_id;
    if (orderId) await J.syncOrder(orderId);
    return json({ ok: true });
  }

  async function route(req, ip) {
    const url = new URL(req.url);
    const parts = url.pathname.replace(/^\/api\/?/, '').split('/').filter(Boolean);
    const [a, b, c] = parts;
    const post = req.method === 'POST';

    if (a === 'square-hook' && post) return squareHook(req);
    if (a === 'terms') return json({ intro: terms.intro, sections: terms.sections, version: terms.version });

    // Browsers can't send this header from another site without permission, so it blocks forged posts.
    if (post && req.headers.get('x-vj') !== '1') return json({ error: 'Refresh the page and try again.' }, 403);
    const body = post ? await req.json().catch(() => ({})) : {};
    const who = { ip, device: req.headers.get('user-agent') ?? '' };

    if (a === 'b' && b) {
      if (!post) return json(await J.customer.view(b));
      if (c === 'accept') return json(await J.customer.accept(b, body, who));
      if (c === 'approve') return json(await J.customer.approve(b, body, who));
      if (c === 'sync') return json(await J.customer.sync(b));
    }
    if (a === 'login' && post) return login(body, ip);
    if (a === 'jobs') {
      if (!signedIn(req)) return json({ error: 'Sign in first.' }, 401);
      if (!b && !post) {
        return json({ jobs: await J.list(), connected: { quo: Boolean(ctx.quo), calls: Boolean(ctx.quoSecret), square: Boolean(ctx.square), calendar: Boolean(ctx.calendar), reader: Boolean(ctx.extract) } });
      }
      if (!b) return json({ job: J.officeView(await J.create(body)) });
      if (!post) return json({ job: J.officeView(await J.get(b)) });
      if (Object.hasOwn(J.actions, c ?? '')) {
        const r = await J.actions[c](b, body);
        return json({ ...r, job: J.officeView(r.job) });
      }
    }
    return json({ error: 'Not found' }, 404);
  }

  return {
    quoHook,
    tick: J.tick,
    async handle(req, ip = '') {
      try { return await route(req, ip); } catch (err) {
        if (err instanceof UserError) return json({ error: err.message, ...err.extra }, err.status);
        console.error(err.message);
        if (err.service) return json({ error: `${err.message}. Nothing else was changed.` }, 502);
        return json({ error: 'Something went wrong on our end. Try again in a minute.' }, 500);
      }
    },
  };
}
