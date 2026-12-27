import { action, api, el, lineTable, money } from '/shared.js';

const app = document.getElementById('app');
const LEADS = ['Google Ads', 'Google LSA', 'Meta Ads', 'Referral', 'Repeat Customer', 'Website/Organic', 'Word of Mouth', 'Other'];
const QUICK = [['15 yd trailer load, labor, hauling and disposal included', ''], ['12 yd trailer load, labor, hauling and disposal included', ''], ['Mattress disposal', '150'], ['Tires or paint, special handling', ''], ['Added labor', '']];
const METHODS = [['venmo', 'Venmo'], ['zelle', 'Zelle'], ['cash', 'Cash'], ['check', 'Check'], ['ach', 'Bank transfer']];
const state = { jobs: [], connected: {}, job: null, flash: null };

const phone = (p) => /^\+1\d{10}$/.test(p) ? `(${p.slice(2, 5)}) ${p.slice(5, 8)}-${p.slice(8)}` : p;
const day = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const clock = (t) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'AM' : 'PM'}`; };
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());

const GROUPS = [
  ['Needs you', (j) => j.problem || j.status === 'draft' || (j.status === 'sent' && j.venmoClaimed)],
  ['Waiting on the customer', (j) => j.status === 'sent'],
  ['On the schedule', (j) => ['booked', 'approved'].includes(j.status)],
  ['Owes you money', (j) => j.status === 'invoiced'],
  ['Finished', (j) => ['paid', 'cancelled'].includes(j.status)],
];
function nextStep(j) {
  if (j.problem) return ['Look at this', true];
  if (j.status === 'draft') return [j.missed ? 'Call back' : 'Check and send', true];
  if (j.status === 'sent') return j.venmoClaimed ? ['Check Venmo', true] : [j.depositReceived ? 'Terms not signed' : 'No deposit yet'];
  if (j.status === 'booked') return [j.quoteWaiting ? 'Price not signed' : j.when.date ? day(j.when.date) : ''];
  if (j.status === 'approved') return [j.changeWaiting ? 'Added work not signed' : 'Price signed'];
  if (j.status === 'invoiced') return [money(j.balance)];
  return [j.status === 'paid' ? 'Paid' : 'Cancelled'];
}

function board() {
  const left = [...state.jobs];
  const sections = GROUPS.map(([title, test]) => {
    const mine = left.filter(test);
    for (const j of mine) left.splice(left.indexOf(j), 1);
    if (title === 'On the schedule') mine.sort((a, b) => `${a.when.date}${a.when.time}`.localeCompare(`${b.when.date}${b.when.time}`));
    else mine.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (!mine.length) return null;
    const owed = title === 'Owes you money' ? money(mine.reduce((n, j) => n + j.balance, 0)) : String(mine.length);
    return el('section', {}, el('h2', {}, title, el('span', { class: 'quiet num' }, owed)), mine.slice(0, title === 'Finished' ? 40 : 300).map((j) => {
      const [text, hot] = nextStep(j);
      return el('button', { class: 'row', type: 'button', 'aria-current': String(state.job?.id === j.id), onclick: () => { location.hash = j.id; } },
        el('b', {}, j.name || phone(j.phone) || 'New job'), el('span', { class: `next ${hot ? 'hot' : ''}` }, text),
        el('span', { class: 'sub' }, [j.when.date && `${day(j.when.date)}${j.when.time ? `, ${clock(j.when.time)}` : ''}`, j.town, j.items].filter(Boolean).join(' · ')));
    }));
  });
  const off = [[state.connected.quo && state.connected.calls, 'Quo'], [state.connected.square, 'Square'], [state.connected.calendar, 'Google Calendar'], [state.connected.reader, 'call reading']].filter(([on]) => !on).map(([, n]) => n);
  app.replaceChildren(
    el('header', { class: 'top' }, el('img', { src: '/logo.png', alt: '' }), el('h1', {}, 'Jobs'), action('New job', async () => { const { job } = await api('jobs', { state: 'VT' }); await load(); location.hash = job.id; })),
    el('div', { class: `board ${state.job ? 'has-job' : ''}` },
      el('div', { class: 'list' }, off.length > 0 && el('p', { class: 'notice warn small' }, `Not connected yet: ${off.join(', ')}.`), sections,
        !state.jobs.length && el('p', { class: 'pad quiet' }, 'Nothing here yet. Calls and texts to your Quo number will show up as jobs to check, or tap New job.')),
      el('div', { class: 'detail' }, state.job ? detail(state.job) : el('p', { class: 'quiet' }, 'Pick a job to see it here.'))));
}

async function run(name, body = {}) {
  const j = state.job;
  try {
    const r = await api(`jobs/${j.id}/${name}`, body);
    state.job = r.job;
    state.flash = r.text && !r.text.sent ? r.text : null;
    await load();
    window.scrollTo(0, 0);
  } catch (e) {
    if (e.data?.canOverride && confirm(`${e.message}\n\nUse this time anyway?`)) return run(name, { ...body, anyway: true });
    throw e;
  }
}

function field(label, key, value, props = {}, unsure = []) {
  const { tag = 'input', kids = [], ...rest } = props;
  const input = el(tag, { name: key, ...rest }, kids);
  input.value = value ?? '';
  const flag = unsure.includes(key);
  return el('label', { class: flag ? 'unsure' : '' }, label, flag && el('span', { class: 'flag' }, ' (hard to hear, please check)'), input);
}
function form(j) {
  const u = j.unsure;
  const lengths = [[30, '30 min'], [60, '1 hour'], [90, '1½ hours'], [120, '2 hours'], [180, '3 hours'], [240, '4 hours'], [360, '6 hours'], [480, '8 hours'], [600, '10 hours']];
  const f = el('form', { class: 'stack', onsubmit: (e) => e.preventDefault() },
    el('div', { class: 'grid2' }, field('Name', 'name', j.name, { autocomplete: 'off' }, u), field('Phone', 'phone', phone(j.phone), { type: 'tel', autocomplete: 'off' })),
    field('Street address', 'street', j.address.street, { autocomplete: 'off' }, u),
    el('div', { class: 'grid-town' }, field('Town', 'town', j.address.town, { autocomplete: 'off' }, u), field('State', 'state', j.address.state, { maxlength: 2 }), field('ZIP', 'zip', j.address.zip, { inputmode: 'numeric' })),
    field('What needs to go', 'items', j.items, { tag: 'textarea' }, u),
    el('div', { class: 'grid3' }, field('Date', 'date', j.when.date, { type: 'date', min: today() }, u), field('Start', 'time', j.when.time, { type: 'time', step: 900 }, u),
      field('Hold', 'minutes', j.when.minutes, { tag: 'select', kids: lengths.map(([v, t]) => el('option', { value: v }, t)) })),
    el('div', { class: 'grid2' }, field('How they found you', 'leadSource', j.leadSource, { list: 'leads', autocomplete: 'off' }), !j.agreement && !j.deposit.received && field('Deposit', 'deposit', j.deposit.amount / 100, { inputmode: 'decimal' })),
    el('datalist', { id: 'leads' }, LEADS.map((l) => el('option', { value: l }))),
    field('Notes for the crew (customer does not see these)', 'notes', j.notes, { tag: 'textarea' }),
    field('Email (optional)', 'email', j.email, { type: 'email', autocomplete: 'off' }));
  return [f, () => Object.fromEntries(new FormData(f))];
}

function charges(start) {
  const box = el('div', { class: 'stack' });
  const total = el('p', { class: 'num' });
  const read = () => [...box.children].map((r) => ({ name: r.querySelector('[name=n]').value, amount: r.querySelector('[name=a]').value })).filter((l) => l.name || l.amount);
  const tally = () => { total.replaceChildren('Total ', el('b', {}, money(Math.round(read().reduce((n, l) => n + (Number(l.amount.replace(/[$,]/g, '')) || 0), 0) * 100)))); };
  const add = (name = '', amount = '') => {
    const r = el('div', { class: 'charge' }, el('label', {}, 'Charge', el('input', { name: 'n', value: name })), el('label', {}, 'Price', el('input', { name: 'a', value: amount, inputmode: 'decimal', placeholder: '0' })),
      el('button', { type: 'button', 'aria-label': `Remove ${name || 'charge'}`, onclick: () => { r.remove(); tally(); } }, '×'));
    box.append(r); tally();
    return r;
  };
  start.forEach((l) => add(l.name, String(l.amount / 100)));
  box.addEventListener('input', tally); tally();
  const chips = el('div', { class: 'chips' }, [...QUICK, ['Something else', '']].map(([n, a]) => el('button', { type: 'button', onclick: () => add(n === 'Something else' ? '' : n, a).querySelector(n === 'Something else' ? '[name=n]' : '[name=a]').focus() }, n.split(',')[0])));
  return [el('div', { class: 'stack' }, box, el('p', { class: 'label' }, 'Add a charge'), chips, total), read];
}
const pick = (list) => el('select', { 'aria-label': 'How they paid' }, list.map(([v, t]) => el('option', { value: v }, t)));
const step = (title, ...kids) => el('section', { class: 'step stack' }, el('h3', {}, title), kids);
const handOver = (j) => el('a', { class: 'btn', href: j.link, target: '_blank', rel: 'noopener' }, 'Open it on this phone to sign');

function steps(j) {
  if (j.status === 'draft') {
    const [f, read] = form(j);
    return [step(j.missed ? 'You missed this call' : 'Check the details, then send', j.missed && el('p', {}, "Call them back. Once you've talked, their details fill in here."), f,
      el('p', { class: 'quiet small' }, 'They get one text with a link to confirm the address, agree to your terms and pay the deposit.'),
      action('Send booking text', () => run('send', { fields: read() }), 'main'), action('Save for later', () => run('save', read())), action('Not a job', () => run('dismiss')))];
  }
  if (j.status === 'sent') {
    const how = pick(METHODS);
    const state1 = j.deposit.received ? `Deposit is in. They still need to agree to the terms.` : j.agreement ? `They agreed to the terms. ${j.deposit.venmoClaimedAt ? 'They said they were paying by Venmo, so check your Venmo.' : 'No deposit yet.'}` : 'No reply yet. Unpaid links get a reminder after a day and again after three.';
    return [step('Waiting on the customer', el('p', { class: 'notice' }, state1),
      !j.deposit.received && [el('label', {}, `Got the ${money(j.deposit.amount)} another way?`, how), action('Yes, record the deposit', () => run('deposit', { method: how.value }), j.deposit.venmoClaimedAt ? 'main' : '')],
      action('Text the link again', () => run('send')))];
  }
  if (j.status === 'booked') {
    const [box, read] = charges(j.quote?.lines ?? []);
    const max = el('input', { inputmode: 'decimal', placeholder: 'Same as the total', value: j.quote && j.quote.maximum > j.quote.total ? j.quote.maximum / 100 : '' });
    const waiting = j.quote && !j.quote.approved;
    return [waiting && step('Waiting for them to sign the price', lineTable(j.quote.lines, [['Total', j.quote.total, 'total']]), handOver(j), action('Check if they signed', () => run('sync'))),
      step(waiting ? 'Change the price' : 'Price the job before you load', box, el('label', {}, 'The most it could cost, if you are not sure of the total', max),
        action('Set price and sign on this phone', async () => { await run('quote', { lines: read(), maximum: max.value }); }, waiting ? '' : 'main'),
        action('Text it to them to sign', () => run('quote', { lines: read(), maximum: max.value, text: true })))];
  }
  if (j.status === 'approved') {
    const c = j.changes.find((x) => !x.approved && !x.withdrawn);
    if (c) return [step('Hold the added work until they sign', lineTable([{ name: c.name, amount: c.amount }], [['New maximum', c.newMaximum, 'total']]), handOver(j), action('Check if they signed', () => run('sync')), action('Take it back', () => run('withdraw', { changeId: c.id })))];
    const name = el('input', {}); const amount = el('input', { inputmode: 'decimal' });
    const [box, read] = charges(j.authorizedLines);
    return [step('Found more to haul?', el('p', { class: 'quiet' }, `They signed for up to ${money(j.authorizedMax)}. Get an OK here before doing the extra work.`),
      el('label', {}, 'Added work', name), el('label', {}, 'Added price', amount),
      action('Text them for an OK', () => run('change', { name: name.value, amount: amount.value, text: true })), action('Have them sign on this phone', () => run('change', { name: name.value, amount: amount.value }))),
    step('Finish the job', el('p', { class: 'quiet' }, 'Everything they signed for is already on the bill.'), box, j.paid > 0 && el('p', {}, `${money(j.paid)} already paid comes off this.`), action('Work is done, make the bill', () => run('finish', { lines: read() }), 'main'))];
  }
  if (j.status === 'invoiced') {
    const how = pick(METHODS); const amount = el('input', { inputmode: 'decimal', value: j.balance / 100 });
    return [step(`${money(j.balance)} due`, lineTable(j.final.lines, [['Total', j.final.total], ['Paid', -j.paid], ['Due', j.balance, 'total']]),
      action(j.invoice ? 'Text the invoice again' : 'Text them the invoice', () => run('invoice'), 'main')),
    step('Paid you directly?', el('div', { class: 'grid2' }, el('label', {}, 'Amount', amount), el('label', {}, 'How', how)), action('Record payment', () => run('pay', { amount: amount.value, method: how.value })))];
  }
  if (j.status === 'paid') return [step('Paid in full', j.balance < 0 && el('p', { class: 'notice warn' }, `The deposit was more than the bill. You owe them ${money(-j.balance)}.`), lineTable(j.final.lines, [['Total', j.final.total, 'total']]))];
  return [step('Cancelled')];
}

// Same column order as the Jobs tab in the True Profit Workbook.
const workbookRow = (j) => {
  const d = new Date(`${j.when.date}T12:00:00`);
  return [d.toLocaleDateString('en-US'), d.toLocaleDateString('en-US', { month: 'short' }), j.name, j.addressText, phone(j.phone), j.leadSource, j.items, j.final.total / 100].map((x) => String(x).replace(/[\t\n]+/g, ' ')).join('\t');
};

function detail(j) {
  const editable = ['sent', 'booked', 'approved'].includes(j.status);
  let edit = null;
  if (editable) {
    const [f, read] = form(j);
    const tell = el('input', { type: 'checkbox', checked: true });
    edit = el('details', {}, el('summary', {}, 'Change the time or details'), el('div', { class: 'stack' }, f, el('label', { class: 'check' }, tell, 'If the time changes, text them the new one'), action('Save changes', () => run('save', { ...read(), textNewTime: tell.checked }))));
  }
  const hasDeposit = j.payments.some((p) => p.for === 'deposit' && p.amount > 0);
  const talk = j.conversations.filter((c) => c.text);
  return el('div', { class: 'stack-lg' },
    el('a', { class: 'back', href: '#' }, 'All jobs'),
    state.flash && el('div', { class: 'notice warn stack' }, el('p', {}, el('b', {}, 'The text was not sent. '), state.flash.reason), el('p', {}, state.flash.body), el('a', { class: 'btn', href: `sms:${j.phone}?&body=${encodeURIComponent(state.flash.body)}` }, 'Open it in Messages')),
    j.problem && el('div', { class: 'notice bad stack' }, el('p', {}, j.problem), action('Taken care of', () => run('resolve'), 'danger')),
    el('header', { class: 'who' }, el('h2', {}, j.name || phone(j.phone) || 'New job'), el('p', { class: 'quiet' }, `Job ${j.number}${j.whenText ? `, ${j.whenText}` : ''}`),
      el('p', { class: 'links' }, j.phone && el('a', { href: `tel:${j.phone}` }, `Call ${phone(j.phone)}`), j.address.street && el('a', { href: `https://www.google.com/maps/search/?${new URLSearchParams({ api: 1, query: j.addressText })}`, target: '_blank', rel: 'noopener' }, j.addressText)),
      j.status !== 'draft' && el('p', {}, j.items), j.status !== 'draft' && j.notes && el('p', { class: 'quiet' }, j.notes)),
    steps(j), edit,
    j.final && action('Copy row for your workbook', () => navigator.clipboard.writeText(workbookRow(j))),
    talk.length > 0 && el('details', {}, el('summary', {}, 'What was said'), talk.map((c) => el('div', { class: 'stack' }, el('p', { class: 'quiet small' }, `${c.kind}, ${new Date(c.at).toLocaleString('en-US')}`), el('pre', {}, c.text)))),
    el('details', {}, el('summary', {}, 'History'), el('ul', { class: 'log' }, [...j.log].reverse().map((l) => el('li', {}, el('time', {}, new Date(l.at).toLocaleString('en-US', { timeZone: 'America/New_York' })), l.text)))),
    editable && el('details', {}, el('summary', {}, 'Cancel this job'), el('div', { class: 'stack' }, hasDeposit
      ? [action('Cancel and refund the deposit', async () => { if (confirm(`Refund ${money(j.paid)} to ${j.name}?`)) await run('cancel', { deposit: 'refund' }); }, 'danger'), action('Cancel and keep the deposit', async () => { if (confirm('Cancel and keep the deposit?')) await run('cancel', { deposit: 'keep' }); }, 'danger')]
      : action('Cancel job', async () => { if (confirm('Cancel this job?')) await run('cancel'); }, 'danger'))));
}

function signIn() {
  const pw = el('input', { type: 'password', autocomplete: 'current-password' });
  const go = action('Sign in', async () => { await api('login', { password: pw.value }); await open(); }, 'main');
  app.replaceChildren(el('form', { class: 'login stack', onsubmit: (e) => { e.preventDefault(); go.querySelector('button').click(); } }, el('img', { src: '/logo.png', alt: 'Vermont Junk' }), el('label', {}, 'Office password', pw), go));
  pw.focus();
}
async function load() {
  const r = await api('jobs');
  state.jobs = r.jobs.filter((j) => j.status !== 'dismissed'); state.connected = r.connected;
  board();
}
async function open() {
  try {
    const id = location.hash.slice(1);
    state.flash = null;
    state.job = id ? (await api(`jobs/${id}`)).job : null;
    if (state.job?.status === 'dismissed') { location.hash = ''; return; }
    await load();
    window.scrollTo(0, 0);
  } catch (e) {
    if (e.status === 401) return signIn();
    if (e.status === 404) { location.hash = ''; return; }
    app.replaceChildren(el('div', { class: 'pad stack' }, el('p', { class: 'notice bad' }, e.message), action('Try again', open)));
  }
}
addEventListener('hashchange', open);
// Refresh when you come back to the page, unless you are in the middle of typing.
document.addEventListener('visibilitychange', () => { if (!document.hidden && !(state.job?.status === 'draft') && !document.activeElement?.matches('input,textarea,select')) open(); });
open();
