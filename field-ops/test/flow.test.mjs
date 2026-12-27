import assert from 'node:assert/strict';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { test } from 'node:test';
import { contextFromEnv, createApp } from '../lib/app.mjs';
import { memoryStore } from '../lib/store.mjs';
import * as terms from '../lib/terms.mjs';
import { fakeServices, quoRequest } from './fakes.mjs';

const SECRET = 'whsec_' + Buffer.from('quo-secret').toString('base64');
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PHONE = '+18025550142';

function setup({ fields = {}, isJob = true, env: more = {}, extract } = {}) {
  const f = fakeServices();
  let time = Date.parse('2027-01-04T15:00:00Z'); // 10 AM in Vermont
  const env = {
    SITE_URL: 'https://book.example', OFFICE_PASSWORD: 'pw', SESSION_SECRET: 's', QUO_API_KEY: 'k', QUO_PHONE_ID: 'PN1', QUO_WEBHOOK_SECRET: SECRET,
    SQUARE_TOKEN: 't', SQUARE_LOCATION_ID: 'L', SQUARE_WEBHOOK_KEY: 'sk', GOOGLE_CLIENT_EMAIL: 'a@b', GOOGLE_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }), GOOGLE_CALENDAR_ID: 'cal', ...more,
  };
  const store = memoryStore();
  const ctx = contextFromEnv(env, {
    store, fetchFn: f.fetch, now: () => new Date(time),
    extract: extract ?? (async () => ({ isJob, unsure: ['town'], fields: { name: 'Pat Doe', email: '', street: '1 Main St', town: 'Ludlow', state: 'VT', zip: '', items: 'Old couch in the garage', notes: '', leadSource: 'Google', date: '2027-01-07', time: '09:00', ...fields } })),
  });
  const app = createApp(ctx);
  let cookie = '';
  const req = async (path, body, headers = {}) => {
    const r = await app.handle(new Request(`https://book.example/api/${path}`, body ? { method: 'POST', body: JSON.stringify(body), headers: { 'x-vj': '1', cookie, ...headers } } : { headers: { cookie, ...headers } }), '1.1.1.1');
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return { status: r.status, ...(await r.json()) };
  };
  const t = {
    f, app, req, store,
    wait: (h) => { time += h * 3600e3; }, now: () => time,
    signIn: () => req('login', { password: 'pw' }),
    signOut: () => { cookie = ''; },
    jobs: async () => (await req('jobs')).jobs,
    job: async (id) => (await req(`jobs/${id}`)).job,
    do: (id, name, body = {}) => req(`jobs/${id}/${name}`, body),
    call: (id = 'AC1', phone = PHONE) => app.quoHook(quoRequest('call.transcript.completed', { callId: id, processingStatus: 'completed', dialogue: [{ content: 'I have a couch', identifier: phone }] }, phone, SECRET, { at: time })),
    text: (words, id = `AC${Math.random()}`) => app.quoHook(quoRequest('message.received', { id, text: words, direction: 'incoming' }, PHONE, SECRET, { at: time })),
    squareNotice: (orderId) => {
      const raw = JSON.stringify({ type: 'payment.updated', data: { object: { payment: { order_id: orderId } } } });
      const sig = createHmac('sha256', 'sk').update(`https://book.example/api/square-hook${raw}`).digest('base64');
      return app.handle(new Request('https://book.example/api/square-hook', { method: 'POST', body: raw, headers: { 'x-square-hmacsha256-signature': sig } }));
    },
  };
  t.ref = async (id) => (await t.job(id)).link.split('/b/')[1];
  t.accept = async (id, pay = 'card', extra = {}) => req(`b/${await t.ref(id)}/accept`, { agree: true, termsVersion: terms.version, pay, address: { street: '1 Main St', town: 'Ludlow', state: 'VT', zip: '' }, ...extra });
  t.sign = async (id, thing, name = 'Pat Doe') => req(`b/${await t.ref(id)}/approve`, { agree: true, termsVersion: terms.version, id: thing, name });
  t.draft = async () => { await t.signIn(); await t.call(); return (await t.jobs())[0].id; };
  t.booked = async () => { const id = await t.draft(); await t.do(id, 'send'); await t.accept(id); await t.squareNotice(f.payOrder((await t.job(id)).deposit.orderId).order_id); return id; };
  t.approved = async (amount = '1500') => { const id = await t.booked(); const { job } = await t.do(id, 'quote', { lines: [{ name: '15 yd trailer load', amount }] }); await t.sign(id, job.quote.id); return id; };
  return t;
}

test('a call becomes a booked, signed, invoiced and paid job', async () => {
  const t = setup();
  const id = await t.draft();
  let job = await t.job(id);
  assert.equal(job.status, 'draft');
  assert.equal(job.phone, PHONE);
  assert.deepEqual(job.unsure, ['town']);
  assert.equal(t.f.texts.length, 0, 'nothing is sent before Adam says so');

  const sent = await t.do(id, 'send', { fields: { items: 'Couch and a freezer' } });
  assert.equal(sent.text.sent, true);
  assert.match(t.f.texts[0].content, /Hi Pat.*Thu, Jan 7 at 9 AM.*\$200 deposit/s);
  assert.equal(t.f.links.size, 0, 'no way to pay exists before the terms are agreed');

  const a = await t.accept(id);
  assert.match(a.payUrl, /square\.link/);
  job = await t.job(id);
  assert.equal(job.agreement.termsVersion, terms.version);
  assert.equal(job.status, 'sent');

  const p = t.f.payOrder(job.deposit.orderId);
  await t.squareNotice(p.order_id);
  await t.squareNotice(p.order_id);
  job = await t.job(id);
  assert.equal(job.status, 'booked');
  assert.equal(job.paid, 20000);
  assert.equal(t.f.events.size, 1);
  assert.equal(t.f.texts.filter((x) => /You're booked/.test(x.content)).length, 1);

  const q = await t.do(id, 'quote', { lines: [{ name: '15 yd trailer load', amount: '1,500' }, { name: 'Mattress disposal', amount: '150' }], text: true });
  await t.sign(id, q.job.quote.id);
  job = await t.job(id);
  assert.equal(job.status, 'approved');

  await t.do(id, 'finish', { lines: job.authorizedLines.map((l) => ({ name: l.name, amount: l.amount / 100 })) });
  const inv = await t.do(id, 'invoice');
  assert.equal(inv.job.balance, 145000);
  assert.equal(t.f.orders.get(inv.job.invoice.orderId).total_money.amount, 145000);
  await t.squareNotice(t.f.payOrder(inv.job.invoice.orderId).order_id);
  job = await t.job(id);
  assert.equal(job.status, 'paid');
  assert.equal(job.balance, 0);
});

test('terms are required, and must be the version shown', async () => {
  const t = setup();
  const id = await t.draft();
  await t.do(id, 'send');
  assert.equal((await t.accept(id, 'card', { agree: false })).status, 400);
  assert.equal((await t.accept(id, 'card', { termsVersion: 'old' })).status, 409);
  assert.equal(t.f.links.size, 0);
});

test('a Venmo deposit without agreed terms does not book the job', async () => {
  const t = setup();
  const id = await t.draft();
  await t.do(id, 'send');
  await t.do(id, 'deposit', { method: 'venmo' });
  assert.equal((await t.job(id)).status, 'sent');
  await t.accept(id, 'none');
  const job = await t.job(id);
  assert.equal(job.status, 'booked');
  assert.equal(job.payments[0].method, 'venmo');
  assert.equal([...t.f.payments.values()][0].amount_money.amount, 20000, 'Venmo money is in Square too');
});

test('the same call twice makes one job, and a later call fills in blanks only', async () => {
  const t = setup();
  const id = await t.draft();
  await t.call('AC1');
  assert.equal((await t.jobs()).length, 1);
  await t.do(id, 'save', { name: 'Patricia Doe' });
  await t.call('AC2');
  assert.equal((await t.jobs()).length, 1);
  assert.equal((await t.job(id)).name, 'Patricia Doe');
});

test('sales calls make no job, missed calls do, and unread calls are still kept', async () => {
  const spam = setup({ isJob: false });
  await spam.signIn(); await spam.call();
  assert.equal((await spam.jobs()).length, 0);

  const t = setup({ extract: async () => { throw new Error('down'); } });
  await t.signIn();
  await t.app.quoHook(quoRequest('call.missed', { id: 'AC9' }, PHONE, SECRET, { at: t.now() }));
  let [j] = await t.jobs();
  assert.equal(j.missed, true);
  await t.call();
  j = await t.job(j.id);
  assert.equal(j.missed, false);
  assert.match(j.problem, /fill it in by hand/);
  assert.match(j.conversations.at(-1).text, /couch/);
});

test('forged notices and strangers are turned away', async () => {
  const t = setup();
  const r = await t.app.quoHook(quoRequest('call.missed', { id: 'x' }, PHONE, 'whsec_' + Buffer.from('wrong').toString('base64'), { at: t.now() }));
  assert.equal(r.status, 401);
  const old = await t.app.quoHook(quoRequest('call.missed', { id: 'x' }, PHONE, SECRET, { at: t.now() - 3600e3 }));
  assert.equal(old.status, 401);
  const sq = await t.app.handle(new Request('https://book.example/api/square-hook', { method: 'POST', body: '{}', headers: { 'x-square-hmacsha256-signature': 'AAAA' } }));
  assert.equal(sq.status, 401);
  assert.equal((await t.req('jobs')).status, 401);
  assert.equal((await t.req('jobs/abc/send', {})).status, 401);
  const id = await t.draft();
  const ref = await t.ref(id);
  assert.equal((await t.req(`b/${ref}`)).status, 404, 'drafts are not visible to customers');
  await t.do(id, 'send');
  t.signOut();
  assert.equal((await t.req(`b/${ref.slice(0, -1)}x`)).status, 404);
  const seen = JSON.stringify(await t.req(`b/${ref}`));
  assert.doesNotMatch(seen, /couch"?,?"?customer|conversations|notes|secret|log/i);
  assert.equal((await t.req('login', { password: 'pw' }, { 'x-vj': '' })).status, 403);
});

test('password guessing is slowed', async () => {
  const t = setup();
  for (let i = 0; i < 8; i++) assert.equal((await t.req('login', { password: 'no' })).status, 401);
  assert.equal((await t.signIn()).status, 429);
});

test('overlapping times need a yes, including things only on Google', async () => {
  const t = setup();
  const id = await t.draft();
  t.f.events.set('abc12', { id: 'abc12', summary: 'Dentist', start: { dateTime: '2027-01-07T10:00:00-05:00' }, end: { dateTime: '2027-01-07T11:00:00-05:00' } });
  const r = await t.do(id, 'send');
  assert.equal(r.status, 409);
  assert.match(r.error, /Dentist/);
  assert.equal(r.canOverride, true);
  assert.equal(t.f.texts.length, 0);
  assert.equal((await t.do(id, 'send', { anyway: true })).job.status, 'sent');
});

test('the bill cannot pass what they signed, until they approve more by text', async () => {
  const t = setup();
  const id = await t.approved();
  const over = await t.do(id, 'finish', { lines: [{ name: 'Load', amount: '1700' }] });
  assert.equal(over.status, 409);
  await t.text('Approve', 'early');
  await t.do(id, 'change', { name: 'Second load', amount: '400', text: true });
  assert.match(t.f.texts.at(-1).content, /Reply APPROVE/);
  assert.equal((await t.do(id, 'finish', { lines: [{ name: 'Load', amount: '1500' }] })).status, 409, 'waits for their answer');
  await t.text('sounds good I guess');
  assert.equal((await t.job(id)).authorizedMax, 150000);
  await t.text('APPROVE');
  const job = await t.job(id);
  assert.equal(job.authorizedMax, 190000);
  assert.equal(job.authorizedLines.length, 2, 'the added charge lands on the bill by itself');
});

test('a price changed after they opened it cannot be signed', async () => {
  const t = setup();
  const id = await t.booked();
  const a = await t.do(id, 'quote', { lines: [{ name: 'Load', amount: '500' }] });
  await t.do(id, 'quote', { lines: [{ name: 'Load', amount: '900' }] });
  assert.equal((await t.sign(id, a.job.quote.id)).status, 409);
});

test('paying by Venmo after an invoice cancels the invoice; card paid first blocks double recording', async () => {
  const t = setup();
  const id = await t.approved();
  await t.do(id, 'finish', { lines: [{ name: 'Load', amount: '1500' }] });
  const first = (await t.do(id, 'invoice')).job.invoice;
  await t.do(id, 'pay', { method: 'venmo', amount: '300' });
  assert.equal(t.f.invoices.get(first.id).status, 'CANCELED');
  let job = await t.job(id);
  assert.equal(job.balance, 100000);
  const second = (await t.do(id, 'invoice')).job.invoice;
  assert.equal(second.total, 100000);
  t.f.payOrder(second.orderId); // paid by card, notice never arrived
  const r = await t.do(id, 'pay', { method: 'cash', amount: '1000' });
  assert.equal(r.status, 409);
  job = await t.job(id);
  assert.equal(job.status, 'paid');
  assert.equal(job.paid, 150000);
  const total = [...t.f.payments.values()].reduce((s, p) => s + p.amount_money.amount, 0);
  assert.equal(total, 150000, 'Square adds up to exactly what was billed');
});

test('a text that may have gone out is not sent twice; one that failed can be retried', async () => {
  const t = setup();
  const id = await t.draft();
  t.f.failQuo = 'number not approved for texting';
  let r = await t.do(id, 'send');
  assert.equal(r.text.sent, false);
  assert.match(r.text.body, /book\.example\/b\//);
  t.f.failQuo = null;
  r = await t.do(id, 'send');
  assert.equal(r.text.sent, true);
  t.f.failQuo = 'timeout';
  await t.accept(id);
  await t.squareNotice(t.f.payOrder((await t.job(id)).deposit.orderId).order_id);
  const job = await t.job(id);
  assert.equal(job.status, 'booked', 'the booking stands even if the text does not send');
  assert.match(job.problem, /may or may not/);
});

test('reminders: daytime only, twice at most, and never after STOP', async () => {
  const t = setup({ fields: { date: '2027-01-20' } });
  const id = await t.draft();
  await t.do(id, 'send');
  const n = () => t.f.texts.length;
  t.wait(12); await t.app.tick(); assert.equal(n(), 1);           // 10 PM
  t.wait(12); await t.app.tick(); await t.app.tick(); assert.equal(n(), 2); // next morning
  t.wait(48); await t.app.tick(); assert.equal(n(), 3);
  t.wait(96); await t.app.tick(); assert.equal(n(), 3);
  assert.equal((await t.job(id)).status, 'sent');

  const s = setup({ fields: { date: '2027-01-20' } });
  await s.do(await s.draft(), 'send');
  await s.text('STOP');
  s.wait(24); await s.app.tick();
  assert.equal(s.f.texts.length, 1);
});

test('missed payment notices are caught on the next check', async () => {
  const t = setup();
  const id = await t.draft();
  await t.do(id, 'send');
  await t.accept(id);
  t.f.payOrder((await t.job(id)).deposit.orderId);
  await t.app.tick();
  assert.equal((await t.job(id)).status, 'booked');
});

test('cancel refunds a card deposit, and asks before choosing', async () => {
  const t = setup();
  const id = await t.booked();
  assert.equal((await t.do(id, 'cancel')).status, 400);
  const r = await t.do(id, 'cancel', { deposit: 'refund' });
  assert.equal(r.job.status, 'cancelled');
  assert.equal(t.f.refunds[0].amount_money.amount, 20000);
  assert.equal(t.f.events.size, 0);
});

test('moving a job updates the calendar and tells the customer', async () => {
  const t = setup();
  const id = await t.booked();
  await t.do(id, 'save', { date: '2027-01-08', time: '13:30', textNewTime: true });
  assert.equal([...t.f.events.values()][0].start.dateTime, '2027-01-08T13:30:00');
  assert.match(t.f.texts.at(-1).content, /Fri, Jan 8 at 1:30 PM/);
});

test('two payments landing together both count', async () => {
  const t = setup();
  const id = await t.approved();
  await t.do(id, 'finish', { lines: [{ name: 'Load', amount: '1500' }] });
  const inv = (await t.do(id, 'invoice')).job.invoice;
  t.f.payOrder(inv.orderId);
  await Promise.all([1, 2, 3].map(() => t.squareNotice(inv.orderId)));
  const job = await t.job(id);
  assert.equal(job.paid, 150000);
  assert.equal(t.f.texts.filter((x) => /Paid in full/.test(x.content)).length, 1);
});

test('if recording a payment fails, the next invoice is a new one, not the cancelled one', async () => {
  const t = setup();
  const id = await t.approved();
  await t.do(id, 'finish', { lines: [{ name: 'Load', amount: '1500' }] });
  const first = (await t.do(id, 'invoice')).job.invoice;
  t.f.downFor = '/payments';
  assert.equal((await t.do(id, 'pay', { method: 'check', amount: '1300' })).status, 502);
  t.f.downFor = null;
  const next = (await t.do(id, 'invoice')).job.invoice;
  assert.notEqual(next.id, first.id);
  assert.equal(t.f.invoices.get(next.id).status, 'UNPAID');
});
