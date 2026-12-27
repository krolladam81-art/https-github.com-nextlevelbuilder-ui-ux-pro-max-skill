// Stand-ins for Quo, Square and Google that keep state and refuse malformed requests.
import { createHmac } from 'node:crypto';

export function fakeServices() {
  const f = { texts: [], orders: new Map(), payments: new Map(), invoices: new Map(), customers: [], events: new Map(), refunds: [], links: new Map(), failQuo: null, seen: new Map(), calls: [] };
  let n = 0;
  const id = (p) => `${p}${++n}`;
  const ok = (b) => new Response(JSON.stringify(b), { status: 200 });
  const bad = (status, detail) => new Response(JSON.stringify({ errors: [{ detail }] }), { status });

  function makeOrder(o) {
    if (!o.location_id || !o.line_items.length || o.line_items.some((l) => !Number.isInteger(l.base_price_money.amount) || l.quantity !== '1')) throw new Error('bad order');
    if (o.reference_id.length > 40) throw new Error('reference too long');
    const total = o.line_items.reduce((s, l) => s + l.base_price_money.amount, 0) - (o.discounts ?? []).reduce((s, d) => s + d.amount_money.amount, 0);
    const order = { ...o, id: id('ORD'), total_money: { amount: total, currency: 'USD' }, tenders: [] };
    f.orders.set(order.id, order);
    return order;
  }
  f.payOrder = (orderId, amount = f.orders.get(orderId).total_money.amount) => {
    const p = { id: id('PAY'), status: 'COMPLETED', order_id: orderId, amount_money: { amount, currency: 'USD' }, created_at: new Date().toISOString() };
    f.payments.set(p.id, p);
    f.orders.get(orderId).tenders.push({ id: p.id, payment_id: p.id });
    const inv = [...f.invoices.values()].find((i) => i.order_id === orderId);
    if (inv) inv.status = 'PAID';
    return p;
  };

  f.fetch = async (url, opt = {}) => {
    const u = new URL(url);
    const body = opt.body && typeof opt.body === 'string' ? JSON.parse(opt.body) : null;
    f.calls.push(`${opt.method} ${u.pathname}`);
    if (u.host === 'api.quo.com') {
      if (f.failQuo === 'timeout') throw new DOMException('slow', 'TimeoutError');
      if (f.failQuo) return new Response(JSON.stringify({ message: f.failQuo }), { status: 400 });
      if (!/^\+\d+$/.test(body.to[0]) || body.content.length > 1600) return bad(400, 'bad text');
      f.texts.push(body);
      return ok({ data: { id: id('MSG') } });
    }
    if (u.host === 'oauth2.googleapis.com') return ok({ access_token: 't' });
    if (u.host === 'www.googleapis.com') {
      const eid = u.pathname.split('/events/')[1];
      if (opt.method === 'GET') return ok({ items: [...f.events.values()] });
      if (opt.method === 'DELETE') { f.events.delete(eid); return new Response(null, { status: 204 }); }
      if (opt.method === 'PUT' && !f.events.has(eid)) return new Response('{"error":{"message":"Not Found"}}', { status: 404 });
      if (!/^[a-v0-9]{5,1024}$/.test(body.id)) return bad(400, 'bad event id');
      f.events.set(body.id, body);
      return ok(body);
    }
    const path = u.pathname.replace('/v2', '');
    if (f.downFor === path) return bad(500, 'Square is down');
    if (body?.idempotency_key) {
      if (path === '/payments' && body.idempotency_key.length > 45) return bad(400, 'key too long');
      const k = path + body.idempotency_key;
      if (f.seen.has(k)) return ok(f.seen.get(k));
      const out = square(path, body, opt.method);
      if (out instanceof Response) return out;
      f.seen.set(k, out);
      return ok(out);
    }
    const out = square(path, body, opt.method);
    return out instanceof Response ? out : ok(out);
  };
  function square(path, body, method) {
    let m;
    if (path === '/customers/search') return { customers: f.customers.filter((c) => c.phone_number === body.query.filter.phone_number.exact) };
    if (path === '/customers') { const c = { ...body, id: id('CUS') }; f.customers.push(c); return { customer: c }; }
    if (path === '/online-checkout/payment-links') {
      const o = makeOrder(body.order);
      const l = { id: id('LNK'), order_id: o.id, url: `${f.checkoutBase ?? 'https://square.link/u'}/${o.id}`, redirect: body.checkout_options.redirect_url };
      f.links.set(o.id, l);
      return { payment_link: l };
    }
    if (path === '/orders') return { order: makeOrder(body.order) };
    if ((m = /^\/orders\/(.+)$/.exec(path))) return { order: f.orders.get(m[1]) };
    if (path === '/payments') {
      if (body.source_id === 'EXTERNAL' && !(body.external_details.type && body.external_details.source)) return bad(400, 'external');
      if (body.amount_money.amount !== f.orders.get(body.order_id).total_money.amount) return bad(400, 'amount does not match order');
      return { payment: f.payOrder(body.order_id) };
    }
    if ((m = /^\/payments\/(.+)$/.exec(path))) return { payment: f.payments.get(m[1]) };
    if (path === '/refunds') { const p = f.payments.get(body.payment_id); p.refunded_money = body.amount_money; f.refunds.push(body); return { refund: { id: id('REF') } }; }
    if (path === '/invoices') { const i = { ...body.invoice, id: id('INV'), version: 0, status: 'DRAFT' }; f.invoices.set(i.id, i); return { invoice: i }; }
    if ((m = /^\/invoices\/(\w+)(?:\/(\w+))?$/.exec(path))) {
      const i = f.invoices.get(m[1]);
      if (method === 'POST' && body.version !== i.version) return bad(400, 'version');
      if (m[2] === 'publish') Object.assign(i, { status: 'UNPAID', version: 1, public_url: `${f.checkoutBase ?? 'https://squareup.com/pay-invoice'}/${i.order_id}` });
      if (m[2] === 'cancel') i.status = 'CANCELED';
      return { invoice: i };
    }
    return bad(404, `no route ${path}`);
  }
  return f;
}

export function quoRequest(type, resource, phone, secret, { id = `evt-${Math.random()}`, at = Date.now(), url = 'http://x/hooks/quo' } = {}) {
  const raw = JSON.stringify({ id, type, createdAt: new Date(at).toISOString(), data: { resource, context: { phoneNumberId: 'PN1', participants: { workspace: ['+18888025865'], external: [phone] } } } });
  const ts = String(Math.floor(at / 1000));
  const sig = createHmac('sha256', Buffer.from(secret.replace('whsec_', ''), 'base64')).update(`${id}.${ts}.${raw}`).digest('base64');
  return new Request(url, { method: 'POST', body: raw, headers: { 'webhook-id': id, 'webhook-timestamp': ts, 'webhook-signature': `v1,${sig}` } });
}
