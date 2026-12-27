import { api, el } from '/shared.js';
const app = document.getElementById('app');
try {
  const t = await api('terms');
  app.replaceChildren(
    el('img', { class: 'logo', src: '/logo.png', alt: 'Vermont Junk Removal & Hauling' }),
    el('div', { class: 'terms' }, el('h1', {}, 'Terms of Service'), el('p', {}, t.intro),
      t.sections.map(([h, b], i) => [el('h2', {}, `${i + 1}. ${h}`), el('p', {}, b)])));
} catch (e) { app.replaceChildren(el('p', { class: 'notice bad' }, e.message)); }
