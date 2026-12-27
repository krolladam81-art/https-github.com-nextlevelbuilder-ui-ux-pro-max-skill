import { action, api, el, lineTable, money } from '/shared.js';

const app = document.getElementById('app');
const ref = location.pathname.split('/')[2] ?? '';
const PHONE = '+18888025865';
const terms = () => el('a', { href: '/terms', target: '_blank', rel: 'noopener' }, 'Terms of Service');
const go = (path, body) => api(`b/${ref}/${path}`, body);

const venmoUrl = (v, cents) => `https://venmo.com/VTJUNK?${new URLSearchParams({ txn: 'pay', amount: (cents / 100).toFixed(2), note: `Job ${v.number}, ${v.address.street}, ${v.address.town}` })}`;

function show(...parts) {
  app.replaceChildren(
    el('img', { class: 'logo', src: '/logo.png', alt: 'Vermont Junk Removal & Hauling' }),
    el('div', { class: 'stack-lg' }, parts),
    el('footer', { class: 'small quiet' }, 'Questions or a different time? ', el('a', { href: `sms:${PHONE}` }, 'Text us'), ' or ', el('a', { class: 'nowrap', href: `tel:${PHONE}` }, 'call 1-888-802-JUNK'), '.'));
}

const plate = (v) => el('div', { class: 'plate' }, el('div', {},
  el('p', { class: 'day' }, v.whenText), el('p', { class: 'where' }, [v.address.street, v.address.town, v.address.state].filter(Boolean).join(', '))));

function booking(v) {
  const input = (k, label, extra) => { const i = el('input', { value: v.address[k], ...extra }); return [i, el('label', {}, label, i)]; };
  const [street, l1] = input('street', 'Street address', { autocomplete: 'street-address' });
  const [town, l2] = input('town', 'Town', { autocomplete: 'address-level2' });
  const [state, l3] = input('state', 'State', { maxlength: 2, autocomplete: 'address-level1' });
  const [zip, l4] = input('zip', 'ZIP', { inputmode: 'numeric', maxlength: 10, autocomplete: 'postal-code' });
  const agree = el('input', { type: 'checkbox', checked: v.agreed });
  const send = (pay) => async () => {
    const r = await go('accept', { agree: agree.checked, termsVersion: v.terms.version, pay, address: { street: street.value, town: town.value, state: state.value, zip: zip.value } });
    if (r.payUrl) { location.href = r.payUrl; return; }
    if (pay === 'venmo' && !r.view.deposit.received) location.href = venmoUrl(r.view, r.view.deposit.amount);
    render(r.view);
  };
  const owes = v.deposit.amount > 0 && !v.deposit.received;
  show(
    el('h1', {}, `Hi ${v.name.split(' ')[0]}, here's your spot`), plate(v),
    el('section', { class: 'stack' }, el('h2', {}, 'Is this the right address?'), l1, el('div', { class: 'grid-town' }, l2, l3, l4)),
    el('section', { class: 'stack' }, el('h2', {}, "What we're hauling"), el('p', {}, v.items)),
    el('section', { class: 'stack' },
      owes && el('h2', {}, `${money(v.deposit.amount)} holds your spot`),
      owes && el('p', {}, v.terms.depositRule),
      v.deposit.received && el('p', { class: 'notice' }, `We have your ${money(v.deposit.amount)} deposit. Agree to the terms and you're booked.`),
      el('label', { class: 'check' }, agree, el('span', {}, 'I have read and agree to the ', terms(), '.')),
      owes ? [v.cardReady && action(`Agree and pay ${money(v.deposit.amount)} by card`, send('card'), 'main'), action('Agree and pay with Venmo', send('venmo'), v.cardReady ? '' : 'main')]
        : action('Agree and book it', send('none'), 'main')),
  );
}

function venmoWait(v) {
  show(el('h1', {}, 'Almost there'), plate(v),
    el('section', { class: 'stack' },
      el('p', {}, `Send ${money(v.deposit.amount)} to @VTJUNK on Venmo. If it asks for the last four digits of our phone number, they're 3166.`),
      el('a', { class: 'btn main', href: venmoUrl(v, v.deposit.amount) }, 'Open Venmo'),
      el('p', { class: 'quiet' }, "Already sent it? We'll text you as soon as we see it and your spot is locked in."),
      v.cardReady && action('Pay by card instead', async () => {
        const r = await go('accept', { agree: true, termsVersion: v.terms.version, pay: 'card', address: v.address });
        if (r.payUrl) location.href = r.payUrl; else render(r.view);
      })));
}

function signing(v, { title, body, id, label }) {
  const name = el('input', { autocomplete: 'name', placeholder: 'Your full name' });
  const agree = el('input', { type: 'checkbox' });
  show(el('h1', {}, title), body,
    el('section', { class: 'stack' },
      el('label', { class: 'check' }, agree, el('span', {}, v.terms.workAuthorization, ' ', el('a', { href: '/terms', target: '_blank', rel: 'noopener' }, 'Read them'))),
      el('label', {}, 'Type your name to sign. This is who we bill.', name),
      action(label, async () => render((await go('approve', { id, name: name.value, agree: agree.checked, termsVersion: v.terms.version })).view), 'main')));
}

const approvedLines = (v) => [...v.quote.lines, ...v.changes];
const sent = (a) => a.reduce((n, x) => n + x.amount, 0);

function render(v) {
  if (v.status === 'cancelled') return show(el('h1', {}, 'This job was cancelled'), el('p', {}, 'Changed your mind? Text us and we will find you a time.'));
  if (v.status === 'sent') {
    if (v.past) return show(el('h1', {}, 'That date has passed'), el('p', {}, 'Text us and we will set a new time.'));
    if (v.agreed && v.deposit.venmoClaimed && !v.deposit.received) return venmoWait(v);
    return booking(v);
  }
  if (v.status === 'booked' && v.quote && !v.quote.approved) {
    const q = v.quote;
    return signing(v, {
      title: 'Your price', id: q.id, label: 'Approve the price',
      body: el('section', { class: 'stack' }, lineTable(q.lines, [['Total', q.total, 'total']]),
        q.maximum > q.total && el('p', { class: 'notice' }, `Authorized Maximum: ${money(q.maximum)}. Work beyond this requires a Change Order.`),
        v.paid > 0 && el('p', { class: 'quiet' }, `Your ${money(v.paid)} deposit comes off this.`)),
    });
  }
  if (v.status === 'booked') {
    return show(el('h1', {}, "You're booked"), plate(v),
      el('section', { class: 'stack' }, v.paid > 0 && el('p', { class: 'notice' }, `Deposit received: ${money(v.paid)}`),
        el('p', {}, "We'll look everything over when we arrive and give you a price to approve before we load anything."),
        el('p', {}, "Set aside anything you're keeping, and tell us about paint, fuel or chemicals ahead of time.")));
  }
  if (v.status === 'approved') {
    if (v.change) {
      const c = v.change;
      return signing(v, { title: `Added work, change order #${c.number}`, id: c.id, label: 'Approve the added work',
        body: el('section', { class: 'stack' }, lineTable([{ name: c.name, amount: c.amount }], [['New maximum', c.newMaximum, 'total']]), el('p', {}, "We'll hold the added work until you approve it.")) });
    }
    return show(el('h1', {}, "Approved. We're on it."), el('section', { class: 'stack' }, lineTable(approvedLines(v), [['Total', sent(approvedLines(v)), 'total']]), el('p', { class: 'quiet' }, `Signed by ${v.quote.approved.name}.`)));
  }
  const paidUp = v.status === 'paid';
  show(el('h1', {}, paidUp ? 'Paid in full. Thank you!' : `Balance due: ${money(v.balance)}`),
    el('section', { class: 'stack' }, lineTable(v.final.lines, [['Total', v.final.total], ['Paid', -v.paid], !paidUp && ['Balance due', v.balance, 'total']].filter(Boolean))),
    !paidUp && el('section', { class: 'stack' },
      v.invoiceUrl && el('a', { class: 'btn main', href: v.invoiceUrl }, 'Pay by card or bank'),
      el('a', { class: 'btn', href: venmoUrl(v, v.balance) }, 'Pay with Venmo'),
      el('p', { class: 'quiet' }, 'You can also pay by Zelle, check or cash.')));
}

try {
  const back = new URLSearchParams(location.search).has('paid');
  let v = await api(`b/${ref}`);
  if (back && v.status === 'sent') {
    show(el('h1', {}, 'Checking your payment…'));
    for (let i = 0; i < 5 && v.status === 'sent'; i++) { v = await go('sync', {}); if (v.status === 'sent') await new Promise((r) => setTimeout(r, 1500)); }
    if (v.status === 'sent') show(el('h1', {}, "We haven't seen the payment yet"), el('p', {}, "If you finished paying, you're all set. It can take a few minutes, and we'll text you."), el('a', { class: 'btn', href: location.pathname }, 'Back to my booking'));
    else render(v);
    history.replaceState(null, '', location.pathname);
  } else render(v);
} catch (e) { show(el('h1', {}, 'We could not open this page'), el('p', {}, e.message)); }
