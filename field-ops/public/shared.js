export function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'class') n.className = v;
    else if (['value', 'checked', 'disabled', 'required'].includes(k)) n[k] = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.flat(9).filter((k) => k !== null && k !== undefined && k !== false));
  return n;
}
export const money = (cents) => (cents < 0 ? '-' : '') + '$' + (Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 });

export async function api(path, body) {
  let res;
  try {
    res = await fetch(`/api/${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-vj': '1' }, body: JSON.stringify(body) } : {});
  } catch {
    throw Object.assign(new Error('No connection. Check your signal and try again.'), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? 'Something went wrong. Try again.'), { status: res.status, data });
  return data;
}

// A button that can't be double-tapped and shows its own error underneath.
export function action(label, fn, cls = '') {
  const err = el('p', { class: 'notice bad', role: 'alert', hidden: true });
  const b = el('button', { type: 'button', class: `btn ${cls}`, onclick: async () => {
    b.disabled = true; b.textContent = 'Working…'; err.hidden = true;
    try { await fn(); } catch (e) { err.textContent = e.message; err.hidden = false; }
    b.disabled = false; b.textContent = label;
  } }, label);
  return el('div', { class: 'stack' }, b, err);
}
export const lineTable = (lines, extra = []) => el('table', { class: 'lines' }, el('tbody', {},
  lines.map((l) => el('tr', {}, el('td', {}, l.name), el('td', {}, money(l.amount)))),
  extra.map(([a, b, cls]) => el('tr', { class: cls }, el('td', {}, a), el('td', {}, money(b))))));
