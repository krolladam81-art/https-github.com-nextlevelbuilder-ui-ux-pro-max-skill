// A practice copy with made-up customers. Nothing here reaches Square, Quo or Google.
//   npm run demo   ->   http://localhost:8888   (password: demo)
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { contextFromEnv, createApp } from './lib/app.mjs';
import { memoryStore } from './lib/store.mjs';
import { localParts } from './lib/util.mjs';
import { fakeServices, quoRequest } from './test/fakes.mjs';

const PORT = Number(process.env.PORT ?? 8888);
const site = `http://localhost:${PORT}`;
const secret = `whsec_${Buffer.from('demo').toString('base64')}`;
const f = fakeServices();
f.checkoutBase = `${site}/practice-checkout`;
const inDays = (n) => localParts(new Date(Date.now() + n * 864e5)).date;

const sofa = {
  unsure: ['street'],
  fields: {
    name: 'Pat Example', email: '', street: '14 Sample Rd', town: 'Ludlow', state: 'VT', zip: '',
    items: 'Sleeper sofa and two armchairs on the second floor, plus a chest freezer in the basement',
    notes: 'Narrow stairs. Wants it gone before renters arrive.', leadSource: 'Google Ads', date: inDays(4), time: '09:00',
  },
};
const garage = {
  unsure: [],
  fields: {
    name: 'Robin Sample', email: '', street: '8 Test Ln', town: 'Manchester', state: 'VT', zip: '',
    items: 'Full garage cleanout', notes: '', leadSource: 'Referral', date: inDays(2), time: '13:00',
  },
};

const app = createApp(contextFromEnv({
  SITE_URL: site, OFFICE_PASSWORD: 'demo', SESSION_SECRET: 'demo',
  QUO_API_KEY: 'x', QUO_PHONE_ID: 'x', QUO_WEBHOOK_SECRET: secret,
  SQUARE_TOKEN: 'x', SQUARE_LOCATION_ID: 'x', SQUARE_WEBHOOK_KEY: 'x',
}, {
  store: memoryStore(), fetchFn: f.fetch,
  extract: async ({ text }) => ({ isJob: true, ...(text.includes('garage') ? garage : sofa) }),
}));

const hear = (callId, phone, dialogue) => app.quoHook(quoRequest('call.transcript.completed', { callId, dialogue }, phone, secret));
await hear('A', '+18025550111', [
  { identifier: '+18025550111', content: 'Hi, I have a sleeper sofa, two armchairs and a freezer.' },
  { userId: 'US1', content: 'We can do that at nine.' },
]);
await hear('B', '+18025550122', [{ identifier: '+18025550122', content: 'I need my garage cleaned out.' }]);
await app.quoHook(quoRequest('call.missed', { id: 'C' }, '+18025550133', secret));

const types = { html: 'text/html', css: 'text/css', js: 'text/javascript', png: 'image/png', svg: 'image/svg+xml' };
const csp = "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:";

async function api(req, res, url) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const r = await app.handle(new Request(url, { method: req.method, headers: req.headers, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined }), '127.0.0.1');
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(await r.text());
}

function checkout(res, url, orderId) {
  if (url.searchParams.has('go')) {
    f.payOrder(orderId);
    res.writeHead(302, { Location: f.links.get(orderId)?.redirect ?? '/' });
    return res.end();
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  const amount = f.orders.get(orderId).total_money.amount / 100;
  return res.end(`<meta name="viewport" content="width=device-width"><h1>Practice checkout</h1><p>Square's payment page goes here: $${amount}</p><p><a href="?go">Pretend to pay</a></p>`);
}

function pageFor(path) {
  if (path.startsWith('/b/')) return 'customer.html';
  if (path === '/terms') return 'terms.html';
  return path === '/' ? 'index.html' : path.slice(1);
}

createServer(async (req, res) => {
  const url = new URL(req.url, site);
  if (url.pathname.startsWith('/api/')) return api(req, res, url);
  const pay = /^\/practice-checkout\/(\w+)$/.exec(url.pathname);
  if (pay) return checkout(res, url, pay[1]);
  const name = pageFor(url.pathname);
  try {
    if (!/^[\w-]+\.\w+$/.test(name)) throw new Error('not a page');
    const file = await readFile(new URL(`public/${name}`, import.meta.url));
    res.writeHead(200, { 'Content-Type': types[name.split('.').pop()], 'Content-Security-Policy': csp });
    return res.end(file);
  } catch {
    res.writeHead(404);
    return res.end('Not found');
  }
}).listen(PORT, () => console.log(`${site}  password: demo`));
