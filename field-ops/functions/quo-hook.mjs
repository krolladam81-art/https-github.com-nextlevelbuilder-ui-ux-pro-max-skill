// Runs in the background because reading a long call can take longer than a normal request allows.
import { liveApp } from '../lib/live.mjs';

export default async (req) => {
  const res = await liveApp().quoHook(req);
  if (res.status === 401) console.warn('Quo notice ignored: signature did not match');
};
export const config = { path: '/hooks/quo', background: true };
