import { liveApp } from '../lib/live.mjs';

export default (req, context) => liveApp().handle(req, context.ip ?? '');
export const config = { path: '/api/*' };
