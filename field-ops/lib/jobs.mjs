// The life of a job:
//   draft -> sent -> booked -> approved -> invoiced -> paid     (or cancelled / dismissed)
import * as terms from './terms.mjs';
import {
  clean, dollars, isDate, isTime, localParts, minutes, randomId, sayAddress, sayWhen, toCents, toE164, UserError,
} from './util.mjs';

export const OPEN = ['draft', 'sent', 'booked', 'approved', 'invoiced'];
const METHODS = ['venmo', 'zelle', 'check', 'cash', 'ach'];
const METHOD_NAMES = { venmo: 'Venmo', zelle: 'Zelle', check: 'check', cash: 'cash', ach: 'bank transfer', card: 'card' };

const sum = (list) => list.reduce((n, x) => n + x.amount, 0);
export const paidSoFar = (job) => sum(job.payments);
export const authorizedMax = (job) => (job.quote?.approved ? job.quote.maximum : 0) + sum(job.changes.filter((c) => c.approved));
export const authorizedLines = (job) => [...(job.quote?.approved ? job.quote.lines : []), ...job.changes.filter((c) => c.approved).map((c) => ({ name: c.name, amount: c.amount }))];
export const balance = (job) => (job.final ? job.final.total - paidSoFar(job) : 0);

export function jobs(ctx) {
  const { store, now, quo, square, calendar, siteUrl } = ctx;
  const link = (job) => `${siteUrl}/b/${job.id}-${job.secret}`;
  const officeLink = (job) => `${siteUrl}/#${job.id}`;
  const note = (job, text) => { job.log.push({ at: now().toISOString(), text }); };

  const summary = (j) => ({
    id: j.id, number: j.number, status: j.status, name: j.name, phone: j.phone, town: j.address.town, when: j.when, items: j.items.slice(0, 120),
    problem: j.problem ?? null, missed: j.missed, venmoClaimed: Boolean(j.deposit.venmoClaimedAt) && !j.deposit.received,
    quoteWaiting: Boolean(j.quote && !j.quote.approved), changeWaiting: j.changes.some((c) => !c.approved && !c.withdrawn),
    depositReceived: Boolean(j.deposit.received), termsAgreed: Boolean(j.agreement),
    balance: balance(j), owed: j.final ? j.final.at : null, updatedAt: j.updatedAt,
  });

  async function change(key, fn, initial) {
    for (let i = 0; i < 12; i++) {
      const cur = await store.get(key);
      if (!cur && initial === undefined) return null;
      const data = cur ? cur.data : structuredClone(initial);
      const out = fn(data);
      if (out === false) return data;
      if (await store.set(key, data, cur ? { onlyIfMatch: cur.etag } : { onlyIfNew: true })) return data;
      await new Promise((r) => setTimeout(r, 15 * (i + 1) * Math.random()));
    }
    throw new UserError('Someone else changed this at the same moment. Try again.', 409);
  }

  const index = (job) => change('index', (ix) => {
    if (ix[job.id]?.updatedAt > job.updatedAt) return false;
    ix[job.id] = summary(job);
  }, {});

  async function update(id, fn) {
    const job = await change(`job/${id}`, (j) => {
      const r = fn(j);
      if (r !== false) j.updatedAt = now().toISOString();
      return r;
    });
    if (!job) throw new UserError('That job was not found.', 404);
    await index(job);
    return job;
  }

  async function get(id) {
    const r = await store.get(`job/${id}`);
    if (!r) throw new UserError('That job was not found.', 404);
    return r.data;
  }

  const list = async () => Object.values((await store.get('index'))?.data ?? {});

  async function rebuildIndex() {
    for (const key of await store.list('job/')) await index((await store.get(key)).data);
  }

  async function create(fields, extra = {}) {
    const counter = await change('counter', (c) => { c.n += 1; }, { n: 1000 });
    const at = now().toISOString();
    const job = {
      id: randomId(10), secret: randomId(26), number: counter.n, status: 'draft', createdAt: at, updatedAt: at,
      name: '', phone: '', email: '', address: { street: '', town: '', state: 'VT', zip: '' }, items: '', notes: '', leadSource: '',
      when: { date: '', time: '', minutes: 120 },
      deposit: { amount: ctx.depositCents, received: false },
      agreement: null, quote: null, changes: [], final: null, invoice: null, payments: [], conversations: [], unsure: [],
      missed: false, textsOff: false, reminders: 0, log: [], ...extra,
    };
    apply(job, fields, { partial: true });
    note(job, extra.origin ?? 'Job added by hand');
    delete job.origin;
    await store.set(`job/${job.id}`, job, { onlyIfNew: true });
    await index(job);
    return job;
  }

  function apply(job, f, { partial = false, fillOnly = false } = {}) {
    const put = (obj, key, value) => {
      if (value === undefined || (fillOnly && (obj[key] || !value))) return;
      obj[key] = value;
    };
    const text = (k, max) => (f[k] === undefined ? undefined : clean(f[k], max));
    put(job, 'name', text('name', 100));
    put(job, 'email', text('email', 120));
    put(job, 'items', text('items', 1000));
    put(job, 'notes', text('notes', 2000));
    put(job, 'leadSource', text('leadSource', 100));
    put(job.address, 'street', text('street', 120));
    put(job.address, 'town', text('town', 60));
    if (f.state && !(fillOnly && job.address.town && !f.town)) job.address.state = clean(f.state, 2).toUpperCase();
    put(job.address, 'zip', text('zip', 10));
    if (f.phone !== undefined && !(fillOnly && job.phone)) {
      const p = toE164(f.phone);
      if (!p && f.phone && !partial) throw new UserError('That phone number does not look right.');
      job.phone = p;
    }
    if (f.date !== undefined) {
      if (f.date && !isDate(f.date)) throw new UserError('Pick a valid date.');
      put(job.when, 'date', f.date);
    }
    if (f.time !== undefined) {
      if (f.time && !isTime(f.time)) throw new UserError('Pick a valid start time.');
      put(job.when, 'time', f.time);
    }
    if (f.minutes !== undefined) {
      const m = Number(f.minutes);
      if (!(m >= 15 && m <= 840)) throw new UserError('Pick how long to hold.');
      job.when.minutes = m;
    }
    if (f.deposit !== undefined) {
      const amount = toCents(f.deposit, 'Deposit');
      if (amount !== job.deposit.amount && (job.deposit.received || job.agreement)) {
        throw new UserError('The deposit is already agreed, so it can no longer be changed.', 409);
      }
      job.deposit.amount = amount;
    }
  }

  function ready(job) {
    const missing = [];
    if (!job.name) missing.push('name');
    if (!job.phone) missing.push('phone number');
    if (!job.address.street) missing.push('street address');
    if (!job.address.town) missing.push('town');
    if (!job.items) missing.push('what needs to go');
    if (!job.when.date) missing.push('date');
    if (!job.when.time) missing.push('start time');
    if (missing.length) throw new UserError(`Still needed: ${missing.join(', ')}.`, 400, { missing });
    if (job.when.date < localParts(now()).date) throw new UserError('That date has already passed.');
  }

  async function conflicts(job) {
    const from = minutes(job.when.time);
    const to = from + job.when.minutes;
    const slots = (await list())
      .filter((j) => j.id !== job.id && ['sent', 'booked', 'approved'].includes(j.status) && j.when.date === job.when.date && j.when.time)
      .map((j) => ({ label: `${j.name}, ${j.town}${j.status === 'sent' ? ' (deposit not in yet)' : ''}`, from: minutes(j.when.time), to: minutes(j.when.time) + j.when.minutes }));
    if (calendar) slots.push(...await calendar.busy(job.when.date, job));
    return slots.filter((s) => s.from < to && from < s.to).map((s) => s.label);
  }

  async function checkSlot(job, anyway) {
    if (anyway) return;
    let clash;
    try { clash = await conflicts(job); } catch (err) {
      throw new UserError(`Couldn't check your calendar (${err.message}).`, 409, { canOverride: true });
    }
    if (clash.length) throw new UserError(`That time overlaps with ${clash.join(' and ')}.`, 409, { canOverride: true });
  }

  // Sends a text at most once per key. If we can't tell whether it went out, it is
  // flagged for Adam rather than sent twice.
  async function textOnce(job, key, body, { automatic = false } = {}) {
    if (!quo) return { sent: false, body, reason: 'Quo is not connected yet, so copy this text and send it yourself.' };
    if (automatic && job.textsOff) return { sent: false, body, reason: 'They asked not to be texted.' };
    const claim = `once/${job.id}/text/${key}`;
    if (!(await store.set(claim, { at: now().toISOString() }, { onlyIfNew: true }))) return { sent: true, repeat: true };
    try {
      await quo.sendText(job.phone, body);
      await update(job.id, (j) => { note(j, `Texted: ${body}`); });
      return { sent: true };
    } catch (err) {
      if (!err.maybeDone) await store.del(claim);
      const problem = err.maybeDone
        ? 'A text may or may not have gone out. Check the thread in Quo before sending it again.'
        : `A text did not send. ${err.message}`;
      await update(job.id, (j) => { j.problem = problem; note(j, `${problem} It read: ${body}`); });
      return { sent: false, body, reason: problem };
    }
  }

  async function saveToCalendar(job) {
    if (!calendar) return;
    try { await calendar.save(job, officeLink(job)); } catch (err) {
      await update(job.id, (j) => { j.problem = `Not on your Google calendar yet. ${err.message}`; j.calendarDue = true; });
      return;
    }
    if (job.calendarDue) await update(job.id, (j) => { j.calendarDue = false; if (j.problem?.startsWith('Not on your Google')) j.problem = null; });
  }

  // Booked needs both: the terms agreed to and the deposit in.
  async function settle(id) {
    let moved = false;
    const job = await update(id, (j) => {
      moved = false;
      if (j.status === 'sent' && j.agreement && (j.deposit.received || j.deposit.amount === 0)) {
        j.status = 'booked';
        note(j, 'Booked');
        moved = true;
      } else if (j.status === 'invoiced' && balance(j) <= 0) {
        j.status = 'paid';
        note(j, 'Paid in full');
        moved = true;
      } else return false;
    });
    if (moved && job.status === 'booked') {
      await saveToCalendar(job);
      const dep = job.deposit.amount ? ` We got your ${dollars(job.deposit.amount)} deposit.` : '';
      await textOnce(job, 'booked', `You're booked for ${sayWhen(job.when)} at ${sayAddress(job.address)}.${dep} Text photos or questions to this number any time. Your job page: ${link(job)}`, { automatic: true });
    }
    if (moved && job.status === 'paid') {
      await textOnce(job, `paid-${job.final.at}`, 'Paid in full. Thank you for choosing Vermont Junk! Adam and Lindsay', { automatic: true });
    }
    return get(id);
  }

  async function linkCustomer(job) {
    if (job.squareCustomerId) return job;
    const customerId = await square.ensureCustomer(job);
    return update(job.id, (j) => { j.squareCustomerId = customerId; });
  }

  function addPayment(job, p) {
    const same = job.payments.find((x) => x.id === p.id);
    if (same) {
      if (same.amount === p.amount) return false;
      same.amount = p.amount;
      note(job, `Square now shows ${dollars(p.amount)} for a ${METHOD_NAMES[same.method]} payment`);
    } else {
      if (p.amount <= 0) return false;
      job.payments.push(p);
      note(job, `Received ${dollars(p.amount)} by ${METHOD_NAMES[p.method]}${p.for === 'deposit' ? ' (deposit)' : ''}`);
    }
    if (p.for === 'deposit') job.deposit.received = sum(job.payments.filter((x) => x.for === 'deposit')) >= job.deposit.amount;
    return true;
  }

  // Asks Square what was really paid, so a missed or repeated notice can't cause a wrong balance.
  async function syncOrder(orderId) {
    const owner = (await store.get(`order/${orderId}`))?.data;
    if (!owner || !square) return null;
    const found = await square.paymentsForOrder(orderId);
    if (found.length) {
      await update(owner.jobId, (j) => {
        let any = false;
        for (const p of found) any = addPayment(j, { ...p, method: 'card', for: owner.for }) || any;
        return any ? undefined : false;
      });
    }
    return settle(owner.jobId);
  }

  async function syncJob(job) {
    for (const id of [job.deposit.orderId, job.invoice?.orderId].filter(Boolean)) await syncOrder(id);
    return get(job.id);
  }

  // Office actions -----------------------------------------------------------

  const need = (job, ...statuses) => {
    if (!statuses.includes(job.status)) throw new UserError(`This job is ${job.status} now, so that no longer applies. Refresh to see where it stands.`, 409);
  };

  function readLines(input) {
    const lines = (Array.isArray(input) ? input : []).map((l) => ({ name: clean(l.name, 200), amount: toCents(l.amount, clean(l.name, 60) || 'Each charge') }));
    if (!lines.length) throw new UserError('Add at least one charge.');
    if (lines.some((l) => !l.name)) throw new UserError('Every charge needs a description.');
    return lines;
  }

  const bookingText = (job) => {
    const first = job.name.split(' ')[0];
    const pay = job.deposit.amount
      ? `confirm the details and pay the ${dollars(job.deposit.amount)} deposit here: ${link(job)}\nIt comes off your final bill.`
      : `confirm the details here: ${link(job)}`;
    return `Hi ${first}, it's Vermont Junk. We have you down for ${sayWhen(job.when)} at ${sayAddress(job.address)}. To lock it in, ${pay}`;
  };

  const actions = {
    async save(id, body) {
      const before = await get(id);
      need(before, 'draft', 'sent', 'booked', 'approved');
      const next = structuredClone(before);
      apply(next, body);
      const moved = ['date', 'time', 'minutes'].some((k) => next.when[k] !== before.when[k]);
      const relocated = JSON.stringify(next.address) !== JSON.stringify(before.address);
      if (before.status !== 'draft') {
        ready(next);
        if (moved) await checkSlot(next, body.anyway);
      }
      const job = await update(id, (j) => {
        need(j, before.status);
        apply(j, body);
        j.unsure = [];
        if (moved && j.status !== 'draft') note(j, `Moved to ${sayWhen(j.when)}`);
      });
      if (['booked', 'approved'].includes(job.status) && (moved || relocated)) await saveToCalendar(job);
      let text;
      if (moved && body.textNewTime && job.status !== 'draft') {
        text = await textOnce(job, `moved-${job.when.date}-${job.when.time}-${job.updatedAt}`, `Your Vermont Junk job is now ${sayWhen(job.when)} at ${sayAddress(job.address)}. If that doesn't work, reply here.`);
      }
      return { job: await get(id), text };
    },

    async send(id, body) {
      await update(id, (j) => { need(j, 'draft', 'sent'); if (body.fields) apply(j, body.fields); j.unsure = []; ready(j); });
      let job = await get(id);
      await checkSlot(job, body.anyway);
      if (job.status === 'draft') job = await update(id, (j) => { need(j, 'draft', 'sent'); j.status = 'sent'; j.sentAt = now().toISOString(); j.missed = false; });
      const count = (job.sends ?? 0) + 1;
      const text = await textOnce(job, `booking-${count}`, bookingText(job));
      if (text.sent) await update(id, (j) => { j.sends = Math.max(j.sends ?? 0, count); });
      return { job: await get(id), text };
    },

    // Deposit that came in by Venmo, Zelle, cash and so on, once Adam has seen it.
    async deposit(id, body) {
      const job = await get(id);
      need(job, 'sent');
      if (!METHODS.includes(body.method)) throw new UserError('Pick how they paid.');
      if (job.deposit.received) throw new UserError('The deposit is already recorded.', 409);
      await recordOutside(job, { amount: job.deposit.amount, method: body.method, for: 'deposit', lines: [{ name: 'Deposit to hold your spot', amount: job.deposit.amount }] });
      return { job: await settle(id) };
    },

    async quote(id, body) {
      const lines = readLines(body.lines);
      const total = sum(lines);
      const maximum = body.maximum === undefined || body.maximum === '' ? total : toCents(body.maximum, 'The most it could cost');
      if (maximum < total) throw new UserError('The most it could cost is lower than the charges add up to.');
      let job = await update(id, (j) => {
        need(j, 'booked');
        j.quote = { id: randomId(6), lines, total, maximum, at: now().toISOString(), approved: null };
        note(j, `Price set at ${dollars(total)}${maximum > total ? `, up to ${dollars(maximum)}` : ''}`);
      });
      const text = body.text
        ? await textOnce(job, `quote-${job.quote.id}`, `Here's your price from Vermont Junk: ${dollars(total)}${maximum > total ? `, and never more than ${dollars(maximum)} without your OK` : ''}. Look it over and approve it here so we can get started: ${link(job)}`)
        : undefined;
      return { job: await get(id), text };
    },

    async change(id, body) {
      const [line] = readLines([{ name: body.name, amount: body.amount }]);
      if (!line.amount) throw new UserError('Enter the added price.');
      let made;
      const job = await update(id, (j) => {
        need(j, 'approved');
        if (j.changes.some((c) => !c.approved && !c.withdrawn)) throw new UserError('One added charge is already waiting for their OK.', 409);
        made = { id: randomId(6), number: j.changes.length + 1, ...line, newMaximum: authorizedMax(j) + line.amount, at: now().toISOString(), approved: null };
        j.changes.push(made);
        note(j, `Asked to add ${line.name}, ${dollars(line.amount)}`);
      });
      const text = body.text
        ? await textOnce(job, `change-${made.id}`, `Change Order #${made.number} for your Vermont Junk job. Added work: ${made.name}. Added price: ${dollars(made.amount)}. New Authorized Maximum: ${dollars(made.newMaximum)}. Reply APPROVE to authorize, or call us. We will hold the added work until we hear from you. ${link(job)}`)
        : undefined;
      return { job: await get(id), text };
    },

    async withdraw(id, body) {
      return { job: await update(id, (j) => {
        const c = j.changes.find((x) => x.id === body.changeId && !x.approved);
        if (!c) throw new UserError('That added charge is no longer waiting.', 409);
        c.withdrawn = true;
        note(j, `Took back the added charge for ${c.name}`);
      }) };
    },

    // Closes the work out. The bill starts from everything approved, so nothing gets left off,
    // and it can't go over what the customer signed.
    async finish(id, body) {
      const lines = readLines(body.lines).filter((l) => l.amount > 0);
      if (!lines.length) throw new UserError('The bill is $0. Add at least one charge.');
      const total = sum(lines);
      await update(id, (j) => {
        need(j, 'approved');
        if (j.changes.some((c) => !c.approved && !c.withdrawn)) throw new UserError('An added charge is still waiting for their OK. Get the OK or take it back first.', 409);
        const max = authorizedMax(j);
        if (total > max) throw new UserError(`They approved up to ${dollars(max)}. Get an OK on the added work before billing ${dollars(total)}.`, 409);
        j.final = { lines, total, at: now().toISOString() };
        j.status = 'invoiced';
        note(j, `Work finished. Bill is ${dollars(total)}, less ${dollars(paidSoFar(j))} already paid`);
      });
      return { job: await settle(id) };
    },

    async invoice(id) {
      let job = await get(id);
      need(job, 'invoiced');
      if (!square) throw new UserError('Square is not connected yet.', 503);
      if (job.invoice?.orderId) { job = await syncJob(job); need(job, 'invoiced'); }
      const credit = paidSoFar(job);
      if (!job.invoice || job.invoice.credit !== credit) {
        if (job.invoice) {
          await square.cancelInvoice(job.invoice.id);
          job = await update(id, dropInvoice);
        }
        job = await linkCustomer(job);
        const made = await square.createInvoice(job, {
          lines: job.final.lines, credit, key: `${job.id}-inv-${job.invoiceRound ?? 0}`, dueDate: localParts(now()).date,
        });
        await store.set(`order/${made.orderId}`, { jobId: id, for: 'balance' });
        job = await update(id, (j) => { j.invoice = { ...made, credit }; note(j, `Square invoice made for ${dollars(balance(j))}`); });
      }
      const n = (job.invoiceSends ?? 0) + 1;
      const text = await textOnce(job, `invoice-${n}`, `Your Vermont Junk job is complete. Your balance is ${dollars(balance(job))}, due today under the Terms of Service you approved. Pay by card or bank here: ${job.invoice.url}\nOr Venmo @VTJUNK, Zelle, check or cash. If anything needs attention, reply within 48 hours.`);
      if (text.sent) await update(id, (j) => { j.invoiceSends = n; });
      return { job: await get(id), text };
    },

    async pay(id, body) {
      let job = await get(id);
      need(job, 'invoiced');
      if (!METHODS.includes(body.method)) throw new UserError('Pick how they paid.');
      const amount = toCents(body.amount);
      if (job.invoice) {
        job = await syncJob(job);
        need(job, 'invoiced');
      }
      const due = balance(job);
      if (!amount || amount > due) throw new UserError(`Enter an amount up to the ${dollars(due)} they owe.`);
      if (job.invoice) {
        await square.cancelInvoice(job.invoice.id);
        job = await update(id, dropInvoice);
      }
      const full = amount === due;
      await recordOutside(job, {
        amount, method: body.method, for: 'balance',
        lines: full ? job.final.lines : [{ name: 'Part payment', amount }], credit: full ? paidSoFar(job) : 0,
      });
      return { job: await settle(id) };
    },

    async cancel(id, body) {
      const job = await get(id);
      need(job, 'draft', 'sent', 'booked', 'approved');
      const deposits = job.payments.filter((p) => p.for === 'deposit' && p.amount > 0);
      if (deposits.length && !['refund', 'keep'].includes(body.deposit)) throw new UserError('Choose whether to refund or keep the deposit.');
      const byHand = [];
      if (body.deposit === 'refund') {
        for (const p of deposits) {
          if (p.method === 'card') {
            if (!square) throw new UserError('Square is not connected, so the card refund was not made.', 503);
            await square.refund(p.id, p.amount, `${p.id}-r`.slice(-45));
          } else byHand.push(`${dollars(p.amount)} by ${METHOD_NAMES[p.method]}`);
        }
      }
      const done = await update(id, (j) => {
        j.status = 'cancelled';
        if (body.deposit === 'refund') for (const p of j.payments) if (p.for === 'deposit') p.amount = 0;
        note(j, deposits.length ? `Cancelled. Deposit ${body.deposit === 'refund' ? 'refunded' : 'kept'}` : 'Cancelled');
        if (byHand.length) j.problem = `Send back ${byHand.join(' and ')} yourself, then refund it in Square so your books match.`;
      });
      if (calendar && ['booked', 'approved'].includes(job.status)) {
        try { await calendar.remove(job); } catch { await update(id, (j) => { j.problem = [j.problem, 'Take this job off your Google calendar.'].filter(Boolean).join(' '); }); }
      }
      return { job: await get(done.id) };
    },

    async dismiss(id) {
      return { job: await update(id, (j) => { need(j, 'draft'); j.status = 'dismissed'; note(j, 'Set aside, not a job'); }) };
    },
    async resolve(id) {
      return { job: await update(id, (j) => { j.problem = null; }) };
    },
    async sync(id) {
      return { job: await syncJob(await get(id)) };
    },
  };

  // The round number gives the next invoice a fresh key, so Square can't hand back the cancelled one.
  function dropInvoice(j) {
    j.invoice = null;
    j.invoiceRound = (j.invoiceRound ?? 0) + 1;
    note(j, 'Cancelled the open Square invoice');
  }

  async function recordOutside(job, { amount, method, for: purpose, lines, credit }) {
    const n = job.payments.length;
    const key = `${job.id}-${purpose === 'deposit' ? 'd' : 'b'}${n}-${amount}`;
    let id = `hand-${key}`;
    if (square) {
      job = await linkCustomer(job);
      id = await square.recordOutsidePayment(job, { lines, credit, amount, method, key });
    }
    await update(job.id, (j) => {
      if (j.payments.length !== n && !j.payments.some((p) => p.id === id)) throw new UserError('A payment just came in. Refresh before recording another.', 409);
      return addPayment(j, { id, amount, method, for: purpose, at: now().toISOString() });
    });
  }

  // Customer page ------------------------------------------------------------

  async function byRef(ref) {
    const m = /^([a-z0-9]{10})-([a-z0-9]{26})$/.exec(ref);
    const r = m && await store.get(`job/${m[1]}`);
    if (!r || r.data.secret !== m[2] || ['draft', 'dismissed'].includes(r.data.status)) {
      throw new UserError('This link is not active. Text us at 1-888-802-5865 and we will send a new one.', 404);
    }
    return r.data;
  }

  const pendingChange = (job) => job.changes.find((c) => !c.approved && !c.withdrawn) ?? null;

  function customerView(job) {
    const signed = (a) => a && { name: a.name, at: a.at };
    const change = pendingChange(job);
    return {
      number: job.number, status: job.status, name: job.name, address: job.address, items: job.items,
      when: job.when, whenText: sayWhen(job.when), past: job.when.date < localParts(now()).date,
      deposit: { amount: job.deposit.amount, received: job.deposit.received, venmoClaimed: Boolean(job.deposit.venmoClaimedAt) },
      agreed: Boolean(job.agreement), cardReady: Boolean(square),
      quote: job.quote && { id: job.quote.id, lines: job.quote.lines, total: job.quote.total, maximum: job.quote.maximum, approved: signed(job.quote.approved) },
      change: change && { id: change.id, number: change.number, name: change.name, amount: change.amount, newMaximum: change.newMaximum },
      changes: job.changes.filter((c) => c.approved).map((c) => ({ name: c.name, amount: c.amount, approved: signed(c.approved) })),
      final: job.final, paid: paidSoFar(job), balance: balance(job), invoiceUrl: job.status === 'invoiced' ? job.invoice?.url ?? null : null,
      terms: { version: terms.version, depositRule: terms.depositRule, workAuthorization: terms.workAuthorization },
    };
  }

  const evidence = (who) => ({ at: now().toISOString(), ip: who.ip, device: clean(who.device, 200), termsVersion: terms.version });

  async function keepTerms() {
    await store.set(`terms/${terms.version}`, { intro: terms.intro, sections: terms.sections, depositRule: terms.depositRule, workAuthorization: terms.workAuthorization }, { onlyIfNew: true });
  }

  const customer = {
    async view(ref) { return customerView(await byRef(ref)); },

    async accept(ref, body, who) {
      let job = await byRef(ref);
      if (body.agree !== true) throw new UserError('Please check the box to agree to the terms.');
      if (body.termsVersion !== terms.version) throw new UserError('Our terms were just updated. Refresh the page and look them over.', 409);
      need(job, 'sent');
      if (job.when.date < localParts(now()).date) throw new UserError('That date has passed. Text us and we will set a new one.', 409);
      const street = clean(body.address?.street, 120);
      const town = clean(body.address?.town, 60);
      if (!street || !town) throw new UserError('We need the street address and town for the job.');
      await keepTerms();
      job = await update(job.id, (j) => {
        need(j, 'sent');
        const old = sayAddress(j.address);
        j.address = { street, town, state: clean(body.address.state, 2).toUpperCase() || j.address.state, zip: clean(body.address.zip, 10) };
        if (sayAddress(j.address) !== old) note(j, `Customer corrected the address from "${old}" to "${sayAddress(j.address)}"`);
        if (!j.agreement) {
          j.agreement = { ...evidence(who), name: j.name, phone: j.phone, when: { ...j.when }, deposit: j.deposit.amount };
          note(j, 'Customer agreed to the Terms of Service');
        }
        if (body.pay === 'venmo' && !j.deposit.received) { j.deposit.venmoClaimedAt ??= now().toISOString(); note(j, 'Customer went to Venmo to pay the deposit'); }
      });
      job = await settle(job.id);
      if (job.status !== 'sent' || job.deposit.received || body.pay !== 'card') return { view: customerView(job) };

      // The payment link is only ever made after the agreement above is stored.
      if (!square) throw new UserError('Card payment is not available right now. Pay by Venmo, or text us.', 503);
      if (!job.deposit.linkUrl) {
        job = await linkCustomer(job);
        const made = await square.depositLink(job, `${link(job)}?paid=1`);
        await store.set(`order/${made.orderId}`, { jobId: job.id, for: 'deposit' });
        job = await update(job.id, (j) => { j.deposit.linkUrl = made.url; j.deposit.orderId = made.orderId; });
      }
      return { view: customerView(job), payUrl: job.deposit.linkUrl };
    },

    async approve(ref, body, who) {
      const job = await byRef(ref);
      const name = clean(body.name, 100);
      if (body.agree !== true || name.length < 2) throw new UserError('Type your name and check the box to approve.');
      if (body.termsVersion !== terms.version) throw new UserError('Our terms were just updated. Refresh the page and look them over.', 409);
      await keepTerms();
      const by = { ...evidence(who), name, how: 'job page' };
      const next = await update(job.id, (j) => {
        if (j.status === 'booked' && j.quote?.id === body.id && !j.quote.approved) {
          j.quote.approved = by;
          j.status = 'approved';
          note(j, `${name} approved the price, up to ${dollars(j.quote.maximum)}`);
          return;
        }
        approveChange(j, body.id, by);
      });
      return { view: customerView(next) };
    },

    async sync(ref) {
      const job = await byRef(ref);
      return customerView(square ? await syncJob(job) : job);
    },
  };

  function approveChange(j, changeId, by) {
    const c = pendingChange(j);
    if (j.status !== 'approved' || !c || c.id !== changeId) throw new UserError('The price has changed since you opened this. Refresh to see the latest.', 409);
    c.approved = by;
    note(j, `${by.name} approved ${c.name}, ${dollars(c.amount)}, by ${by.how}`);
  }

  // Calls and texts from Quo --------------------------------------------------

  async function fromConversation({ phone, kind, text, at, sourceId }) {
    phone = toE164(phone);
    if (!phone) return null;
    const mine = (await list()).filter((j) => j.phone === phone && OPEN.includes(j.status)).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    const date = localParts(new Date(at)).date;
    const talk = { kind, text, at, sourceId };

    if (kind === 'text') {
      if (/^\s*(stop|stopall|unsubscribe|cancel|end|quit)\s*$/i.test(text)) {
        for (const j of mine) await update(j.id, (x) => { x.textsOff = true; note(x, `Customer texted "${text.trim()}". Automatic texts are off.`); });
        return null;
      }
      if (/^\s*approved?[.!]*\s*$/i.test(text)) {
        const waiting = [];
        for (const s of mine.filter((j) => j.changeWaiting)) waiting.push(await get(s.id));
        if (waiting.length === 1) {
          const target = waiting[0];
          const c = pendingChange(target);
          // Only counts if it was texted after the change order went out.
          if (c && at >= c.at) {
            const job = await update(target.id, (j) => approveChange(j, c.id, { at, name: j.name, how: 'text reply', messageId: sourceId, words: text.trim() }));
            await textOnce(job, `change-ok-${c.id}`, `Got it, thank you. Added: ${c.name}, ${dollars(c.amount)}. New maximum: ${dollars(c.newMaximum)}.`, { automatic: true });
            return job;
          }
        }
      }
    }

    const target = mine[0];
    if (target && target.status !== 'draft') {
      return update(target.id, (j) => { j.conversations.push(talk); note(j, kind === 'missed call' ? 'Missed a call from them' : kind === 'text' ? `They texted: ${text.slice(0, 300)}` : `Spoke by phone (${kind})`); });
    }
    if (kind === 'missed call') {
      if (target) return update(target.id, (j) => { j.missed = true; note(j, 'Missed a call from them'); });
      return create({ phone }, { missed: true, conversations: [talk], origin: 'Missed call. Call them back.' });
    }

    let read = null;
    let trouble = null;
    if (ctx.extract) {
      try { read = await ctx.extract({ text, kind, date }); } catch (err) { trouble = `Couldn't read this ${kind} automatically, so fill it in by hand. ${err.message}`.slice(0, 300); }
    }
    if (read && !read.isJob) {
      if (!target) return null;
      return update(target.id, (j) => { j.conversations.push(talk); if (kind === 'call') j.missed = false; });
    }
    const fields = read?.fields ?? {};
    if (fields.date && fields.date < localParts(now()).date) { fields.date = ''; fields.time = ''; }
    if (target) {
      return update(target.id, (j) => {
        need(j, 'draft');
        apply(j, fields, { fillOnly: true, partial: true });
        j.conversations.push(talk);
        j.unsure = [...new Set([...j.unsure, ...(read?.unsure ?? [])])];
        if (kind === 'call') j.missed = false;
        if (trouble) j.problem = trouble;
        note(j, `Added details from a ${kind}`);
      });
    }
    return create({ ...fields, phone }, { conversations: [talk], unsure: read?.unsure ?? [], problem: trouble, origin: `Drafted from a ${kind}` });
  }

  // Runs every 15 minutes ------------------------------------------------------

  async function tick() {
    const { hour, date } = localParts(now());
    for (const s of await list()) {
      try {
        if (!['sent', 'booked', 'approved', 'invoiced'].includes(s.status)) continue;
        let job = await get(s.id);
        if (square && (job.deposit.orderId && !job.deposit.received || job.invoice)) job = await syncJob(job);
        if (job.calendarDue && ['booked', 'approved'].includes(job.status)) await saveToCalendar(job);
        if (job.status === 'sent' && job.sends && hour >= 9 && hour < 19 && job.when.date >= date && !job.deposit.received && !job.deposit.venmoClaimedAt && job.reminders < 2) {
          const hours = (now() - new Date(job.sentAt)) / 3600e3;
          if (hours >= (job.reminders === 0 ? 20 : 68)) {
            const n = job.reminders + 1;
            job = await update(job.id, (j) => { j.reminders = n; });
            await textOnce(job, `reminder-${n}`, `Hi ${job.name.split(' ')[0]}, your Vermont Junk spot for ${sayWhen(job.when)} isn't locked in yet. Confirm here: ${link(job)}\nChanged your mind? Just let us know.`, { automatic: true });
          }
        }
      } catch (err) {
        console.error('tick', s.id, err.message);
      }
    }
    if (hour === 3) await rebuildIndex();
  }

  const officeView = (job) => ({
    ...job, secret: undefined, link: link(job), whenText: job.when.date && job.when.time ? sayWhen(job.when) : '', addressText: sayAddress(job.address),
    authorizedMax: authorizedMax(job), authorizedLines: authorizedLines(job), paid: paidSoFar(job), balance: balance(job),
    preview: job.name && job.when.date && job.when.time ? bookingText(job) : '',
  });

  return { list, get, create, actions, customer, fromConversation, syncOrder, tick, officeView };
}
