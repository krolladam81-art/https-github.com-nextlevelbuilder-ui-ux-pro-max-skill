import { contextFromEnv, createApp } from './app.mjs';
import { extractor } from './extract.mjs';
import { netlifyStore } from './store.mjs';

export function liveApp() {
  const env = process.env;
  const extract = env.READER_API_KEY && env.READER_MODEL ? extractor({ apiKey: env.READER_API_KEY, model: env.READER_MODEL }) : null;
  return createApp(contextFromEnv(env, { store: netlifyStore(), extract }));
}
