// Server-side notebook service: the same ops + chat engine as the artifact, applied to SQLite,
// serialised so the WeChat webhook and the web page never overwrite each other.
import { cloudInitialData, type AppData, type Subscription } from '../artifact/src/model.ts';
import { buildDemo, demoProvider } from '../artifact/src/demo.ts';
import { handleMessage, replan, type ChatOutcome } from '../artifact/src/engine.ts';
import { applyOp, resyncDemoSubs, windowOf, type Op, type OpEnv, type ParseFn } from '../artifact/src/ops.ts';
import { buildExportIcs, fetchIcsText, isValidSubscriptionUrl, parseIcs } from './ics.ts';
import { makeAi } from './ai.ts';
import type { Store } from './store.ts';
import { uid } from './time.ts';

export const nodeParse: ParseFn = (text, sub, subjects, from, to) => parseIcs(text, sub, subjects, { from, to });

export class NotebookService {
  private chain: Promise<unknown> = Promise.resolve();
  private seedDemo: boolean;
  constructor(
    public store: Store,
    private clock: () => Date = () => new Date(),
    opts: { seedDemo?: boolean } = {},
  ) {
    this.seedDemo = opts.seedDemo !== false;
  }

  /** Run mutations one at a time. */
  private serial<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => undefined);
    return next;
  }

  env(now = this.clock()): OpEnv {
    return { now, parse: nodeParse, demo: (n) => buildDemo(n, nodeParse), demoText: demoProvider };
  }

  /** Current notebook, initialized on first run (clean AP slate in cloud mode, demo in local/desktop mode). */
  data(): AppData {
    let d = this.store.loadData();
    if (!d) {
      d = this.seedDemo ? buildDemo(this.clock(), nodeParse) : cloudInitialData(this.clock());
      this.store.saveData(d);
    }
    return d;
  }

  snapshot() {
    return { data: replan(this.data(), this.clock()), rev: this.store.rev };
  }

  op(op: Op) {
    return this.serial(() => {
      const r = applyOp(this.data(), op, this.env());
      if (!r.error) this.store.saveData(r.data);
      return { ...r, rev: this.store.rev };
    });
  }

  chat(text: string, channel: 'app' | 'wechat', sender: string | null): Promise<ChatOutcome & { rev: number }> {
    return this.serial(async () => {
      const { ai, off } = makeAi(this.store);
      const r = await handleMessage(this.data(), text, { now: this.clock(), channel, sender, ai });
      this.store.saveData(r.data);
      return { ...r, note: r.note ?? off, rev: this.store.rev };
    });
  }

  addSubscription(name: string, kind: Subscription['kind'], url: string) {
    return this.serial(async () => {
      if (!isValidSubscriptionUrl(url)) return { data: this.data(), error: '链接要以 https:// 或 webcal:// 开头', rev: this.store.rev };
      const d = this.data();
      const sub: Subscription = { id: uid('sub_'), name, url: url.trim(), kind, lastSync: null, lastError: null, eventCount: 0 };
      try {
        await this.syncOne(d, sub);
      } catch (e: any) {
        return { data: d, error: e?.message ?? String(e), rev: this.store.rev };
      }
      d.subscriptions.push(sub);
      const out = replan(d, this.clock());
      this.store.saveData(out);
      return { data: out, message: `已订阅「${name}」，导入 ${sub.eventCount} 个事件`, rev: this.store.rev };
    });
  }

  private async syncOne(d: AppData, sub: Subscription) {
    const now = this.clock();
    const { from, to } = windowOf(now);
    const text = await fetchIcsText(sub.url, (u) => demoProvider(u, now));
    const evs = parseIcs(text, sub, d.settings.subjects, { from, to });
    d.events = d.events.filter((e) => e.source !== sub.id).concat(evs);
    sub.eventCount = evs.length;
    sub.lastSync = now.toISOString();
    sub.lastError = null;
  }

  /** Refresh every subscription (manual button + timer). Failures are recorded per feed, never fatal. */
  syncAll() {
    return this.serial(async () => {
      const d = this.data();
      const errors: string[] = [];
      resyncDemoSubs(d, this.env());
      for (const s of d.subscriptions) {
        if (!/^(https?|webcals?):\/\//i.test(s.url)) continue;
        try {
          await this.syncOne(d, s);
        } catch (e: any) {
          s.lastError = e?.message ?? String(e);
          errors.push(`${s.name}：${s.lastError}`);
        }
      }
      const out = replan(d, this.clock());
      this.store.saveData(out);
      return { data: out, error: errors.length ? errors.join('；') : undefined, message: '全部订阅已同步', rev: this.store.rev };
    });
  }

  /** Replace the whole notebook with a backup file (from the Mac server, the Windows app or the artifact). */
  restore(backup: any) {
    return this.serial(() => {
      const d = backup?.data;
      if (backup?.format !== 'classflow-backup' || !d || d.version !== 1 || !Array.isArray(d.tasks) || !Array.isArray(d.events)) throw new Error('这不是 ClassFlow 备份文件');
      const out = replan(d as AppData, this.clock());
      this.store.saveData(out);
      if (backup.doodles && typeof backup.doodles === 'object') for (const [k, v] of Object.entries(backup.doodles)) if (Array.isArray(v)) this.store.saveDoodle(k, v as any);
      return { data: out, message: `已恢复备份：${out.tasks.length} 个任务、${out.grades.length} 条成绩、${out.events.length} 个日历事件`, rev: this.store.rev };
    });
  }

  exportIcs(): string {
    const d = this.data();
    return buildExportIcs({ tasks: d.tasks, blocks: d.blocks, courses: d.courses, manualCourses: d.events.filter((e) => e.source === 'manual'), now: this.clock() });
  }
}
