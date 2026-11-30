// Per-viewer persistence: the artifact db (private data/users/<id>/ subtree) when available,
// falling back to this browser's localStorage. Data is split into a few documents (each < 256 KiB).
import type { AppData, Stroke } from '../model.ts';

type Part = 'planner' | 'calendar' | 'records' | 'chat';
const PARTS: Record<Part, (keyof AppData)[]> = {
  planner: ['version', 'demo', 'settings', 'tasks', 'blocks', 'usage'],
  calendar: ['subscriptions', 'events', 'courses'],
  records: ['grades', 'targets', 'logs'],
  chat: ['messages'],
};

export interface Persist {
  mode: 'db' | 'local' | 'memory';
  load(): Promise<{ data: AppData | null; doodles: Record<string, Stroke[]> }>;
  save(d: AppData): void;
  saveDoodle(key: string, strokes: Stroke[]): void;
}

const LS = 'classflow.v1.';
const lsGet = (k: string) => {
  try {
    return localStorage.getItem(LS + k);
  } catch {
    return null;
  }
};
const lsSet = (k: string, v: string) => {
  try {
    localStorage.setItem(LS + k, v);
    return true;
  } catch {
    return false;
  }
};

function slice(d: AppData, p: Part) {
  const o: Record<string, unknown> = {};
  for (const k of PARTS[p]) o[k] = d[k];
  return o;
}

/** Serialises writes per document: one in flight, the latest pending one replaces older ones. */
function writer(write: (key: string, body: Record<string, unknown>) => Promise<void>) {
  const busy = new Map<string, boolean>();
  const pending = new Map<string, Record<string, unknown>>();
  const run = async (key: string) => {
    if (busy.get(key)) return;
    const body = pending.get(key);
    if (!body) return;
    pending.delete(key);
    busy.set(key, true);
    try {
      await write(key, body);
    } catch (e) {
      console.warn('[classflow] save failed', key, e);
    } finally {
      busy.set(key, false);
      if (pending.has(key)) void run(key);
    }
  };
  return (key: string, body: Record<string, unknown>) => {
    pending.set(key, body);
    void run(key);
  };
}

export async function openPersist(): Promise<Persist> {
  const claude = (window as any).claude;
  let db: any = null;
  let id: string | null = null;
  try {
    if (claude?.use) {
      const [d, u] = await Promise.all([claude.use('db'), claude.use('user')]);
      id = u ? await u.id() : null;
      db = d && id ? d : null;
    }
  } catch {
    db = null;
  }
  const last = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let queued: AppData | null = null;

  if (db && id) {
    const base = `data/users/${id}`;
    const put = writer((key, body) => db.doc(`${base}/${key}`).set(body));
    const flush = () => {
      if (!queued) return;
      for (const p of Object.keys(PARTS) as Part[]) {
        const body = slice(queued, p);
        const s = JSON.stringify(body);
        if (last.get(p) === s) continue;
        last.set(p, s);
        put(p, body);
      }
      queued = null;
    };
    return {
      mode: 'db',
      async load() {
        const parts = await Promise.race([
          Promise.all((Object.keys(PARTS) as Part[]).map(async (p) => [p, await db.doc(`${base}/${p}`).get()] as const)),
          new Promise<null>((r) => setTimeout(() => r(null), 10000)),
        ]);
        let data: AppData | null = null;
        if (parts && parts.every(([, s]) => s.exists)) {
          data = {} as AppData;
          for (const [p, s] of parts) {
            const body = s.data() as Record<string, unknown>;
            last.set(p, JSON.stringify(body));
            Object.assign(data, JSON.parse(JSON.stringify(body)));
          }
        }
        const dsnap = await db.doc(`${base}/doodles`).get().catch(() => null);
        const doodles = (dsnap?.exists ? (JSON.parse(JSON.stringify(dsnap.data())).byKey as Record<string, Stroke[]>) : null) ?? {};
        doodleCache = doodles;
        return { data, doodles };
      },
      save(d) {
        queued = d;
        if (timer) clearTimeout(timer);
        timer = setTimeout(flush, 600);
      },
      saveDoodle(key, strokes) {
        doodleCache = { ...doodleCache, [key]: strokes };
        if (dTimer) clearTimeout(dTimer);
        dTimer = setTimeout(() => put('doodles', { byKey: doodleCache }), 800);
      },
    };
  }

  const canLS = lsSet('probe', '1');
  return {
    mode: canLS ? 'local' : 'memory',
    async load() {
      let data: AppData | null = null;
      const parts = (Object.keys(PARTS) as Part[]).map((p) => [p, lsGet(p)] as const);
      if (parts.every(([, v]) => v)) {
        data = {} as AppData;
        for (const [, v] of parts) Object.assign(data, JSON.parse(v!));
      }
      let doodles: Record<string, Stroke[]> = {};
      try {
        doodles = JSON.parse(lsGet('doodles') ?? '{}');
      } catch {
        /* ignore */
      }
      doodleCache = doodles;
      return { data, doodles };
    },
    save(d) {
      queued = d;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (!queued) return;
        for (const p of Object.keys(PARTS) as Part[]) lsSet(p, JSON.stringify(slice(queued, p)));
        queued = null;
      }, 400);
    },
    saveDoodle(key, strokes) {
      doodleCache = { ...doodleCache, [key]: strokes };
      lsSet('doodles', JSON.stringify(doodleCache));
    },
  };
}

let doodleCache: Record<string, Stroke[]> = {};
let dTimer: ReturnType<typeof setTimeout> | null = null;
