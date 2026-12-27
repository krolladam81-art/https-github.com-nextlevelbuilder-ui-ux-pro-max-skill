import { createHmac, timingSafeEqual } from 'node:crypto';
import { callService, UserError } from './util.mjs';

const usd = (amount) => ({ amount, currency: 'USD' });

export function squareClient({ token, locationId, base = 'https://connect.squareup.com' }, fetchFn) {
  const call = (method, path, body) =>
    callService(fetchFn, 'Square', `${base}/v2${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Square-Version': '2026-12-16', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });

  const order = (job, lines, credit = 0) => ({
    location_id: locationId,
    customer_id: job.squareCustomerId,
    reference_id: `Job ${job.number}`,
    line_items: lines.map((l) => ({
      name: l.name.slice(0, 500),
      quantity: '1',
      note: l.note ? l.note.slice(0, 2000) : undefined,
      base_price_money: usd(l.amount),
    })),
    discounts: credit > 0
      ? [{ uid: 'credit', name: 'Deposit and payments received', type: 'FIXED_AMOUNT', scope: 'ORDER', amount_money: usd(credit) }]
      : undefined,
  });

  return {
    async ensureCustomer(job) {
      if (job.squareCustomerId) return job.squareCustomerId;
      const found = await call('POST', '/customers/search', {
        limit: 1, query: { filter: { phone_number: { exact: job.phone } } },
      });
      if (found?.customers?.[0]) return found.customers[0].id;
      const [given, ...rest] = job.name.split(/\s+/);
      const made = await call('POST', '/customers', {
        idempotency_key: `${job.id}-cust`,
        given_name: given,
        family_name: rest.join(' ') || undefined,
        phone_number: job.phone,
        email_address: job.email || undefined,
        address: {
          address_line_1: job.address.street, locality: job.address.town,
          administrative_district_level_1: job.address.state, postal_code: job.address.zip || undefined, country: 'US',
        },
        note: job.leadSource ? `Heard about us: ${job.leadSource}` : undefined,
      });
      return made.customer.id;
    },

    async depositLink(job, redirectUrl) {
      const r = await call('POST', '/online-checkout/payment-links', {
        idempotency_key: `${job.id}-dep-${job.deposit.amount}`,
        order: order(job, [{ name: 'Deposit to hold your spot', note: 'Comes off your final bill.', amount: job.deposit.amount }]),
        checkout_options: {
          redirect_url: redirectUrl, ask_for_shipping_address: false,
          accepted_payment_methods: { apple_pay: true, google_pay: true, cash_app_pay: true, afterpay_clearpay: false },
        },
        pre_populated_data: { buyer_phone_number: job.phone, buyer_email: job.email || undefined },
        payment_note: `Job ${job.number} deposit`,
      });
      return { id: r.payment_link.id, url: r.payment_link.url, orderId: r.payment_link.order_id };
    },

    // Every payment made against an order, with refunds already taken off.
    async paymentsForOrder(orderId) {
      const { order: o } = await call('GET', `/orders/${encodeURIComponent(orderId)}`);
      const ids = (o?.tenders ?? []).map((t) => t.payment_id ?? t.id).filter(Boolean);
      const out = [];
      for (const id of ids) {
        const { payment: p } = await call('GET', `/payments/${encodeURIComponent(id)}`);
        if (p?.status === 'COMPLETED') {
          out.push({ id: p.id, amount: p.amount_money.amount - (p.refunded_money?.amount ?? 0), at: p.created_at });
        }
      }
      return out;
    },

    // Money that came in outside Square (Venmo, Zelle, check, cash), written into Square's books.
    async recordOutsidePayment(job, { lines, credit = 0, amount, method, key }) {
      const made = await call('POST', '/orders', { idempotency_key: `${key}-o`, order: order(job, lines, credit) });
      const total = made.order.total_money.amount;
      if (total !== amount) throw new UserError(`Square totals this at ${total / 100}, not ${amount / 100}. Nothing was recorded.`);
      const details = method === 'cash'
        ? { source_id: 'CASH', cash_details: { buyer_supplied_money: usd(amount) } }
        : {
            source_id: 'EXTERNAL',
            external_details: {
              type: { venmo: 'SOCIAL', zelle: 'BANK_TRANSFER', ach: 'BANK_TRANSFER', check: 'CHECK' }[method] ?? 'OTHER',
              source: { venmo: 'Venmo', zelle: 'Zelle', ach: 'Bank transfer', check: 'Check' }[method] ?? 'Other',
            },
          };
      const paid = await call('POST', '/payments', {
        idempotency_key: `${key}-p`, location_id: locationId, customer_id: job.squareCustomerId,
        order_id: made.order.id, amount_money: usd(amount), note: `Job ${job.number}`, ...details,
      });
      return paid.payment.id;
    },

    async createInvoice(job, { lines, credit, key, dueDate }) {
      const made = await call('POST', '/orders', { idempotency_key: `${key}-o`, order: order(job, lines, credit) });
      const draft = await call('POST', '/invoices', {
        idempotency_key: `${key}-i`,
        invoice: {
          location_id: locationId,
          order_id: made.order.id,
          primary_recipient: { customer_id: job.squareCustomerId },
          payment_requests: [{ request_type: 'BALANCE', due_date: dueDate }],
          delivery_method: 'SHARE_MANUALLY',
          accepted_payment_methods: { card: true, bank_account: true, cash_app_pay: true },
          title: `Vermont Junk, job ${job.number}`,
          description: `Work at ${job.address.street}, ${job.address.town}. Due on completion under the Terms of Service you agreed to.`,
          sale_or_service_date: job.when.date,
        },
      });
      const pub = await call('POST', `/invoices/${draft.invoice.id}/publish`, {
        idempotency_key: `${key}-pub`, version: draft.invoice.version,
      });
      return { id: pub.invoice.id, url: pub.invoice.public_url, orderId: made.order.id, total: made.order.total_money.amount };
    },

    async cancelInvoice(id) {
      const { invoice } = await call('GET', `/invoices/${id}`);
      if (invoice.status === 'CANCELED') return;
      if (!['UNPAID', 'SCHEDULED'].includes(invoice.status)) {
        throw new UserError(`Square shows this invoice as ${invoice.status.toLowerCase().replace(/_/g, ' ')}. Check it in Square first.`, 409);
      }
      await call('POST', `/invoices/${id}/cancel`, { version: invoice.version });
    },

    async refund(paymentId, amount, key) {
      await call('POST', '/refunds', {
        idempotency_key: key, payment_id: paymentId, amount_money: usd(amount), reason: 'Deposit refunded',
      });
    },
  };
}

export function validSquareSignature(signature, rawBody, key, notificationUrl) {
  if (!signature || !key) return false;
  const want = createHmac('sha256', key).update(notificationUrl + rawBody).digest();
  const got = Buffer.from(signature, 'base64');
  return got.length === want.length && timingSafeEqual(got, want);
}
