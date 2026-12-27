import { liveApp } from '../lib/live.mjs';

export default () => liveApp().tick();
export const config = { schedule: '*/15 * * * *' };
