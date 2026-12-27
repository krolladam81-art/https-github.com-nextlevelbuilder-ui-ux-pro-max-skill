// Storage with "only if unchanged" writes, so two people acting at once can't
// overwrite each other. Same interface for Netlify Blobs and for tests/demo.
import { getStore } from '@netlify/blobs';

export function netlifyStore() {
  const s = getStore({ name: 'field-ops', consistency: 'strong' });
  return {
    async get(key) {
      const r = await s.getWithMetadata(key, { type: 'json' });
      return r ? { data: r.data, etag: r.etag } : null;
    },
    async set(key, data, cond = {}) {
      const r = await s.setJSON(key, data, cond);
      return r.modified;
    },
    del: (key) => s.delete(key),
    async list(prefix) {
      const r = await s.list({ prefix });
      return r.blobs.map((b) => b.key);
    },
  };
}

export function memoryStore() {
  const m = new Map();
  let n = 0;
  return {
    async get(key) {
      const v = m.get(key);
      return v ? { data: JSON.parse(v.json), etag: v.etag } : null;
    },
    async set(key, data, { onlyIfNew, onlyIfMatch } = {}) {
      const cur = m.get(key);
      if (onlyIfNew && cur) return false;
      if (onlyIfMatch && cur?.etag !== onlyIfMatch) return false;
      m.set(key, { json: JSON.stringify(data), etag: `e${++n}` });
      return true;
    },
    async del(key) { m.delete(key); },
    async list(prefix) { return [...m.keys()].filter((k) => k.startsWith(prefix)); },
  };
}
