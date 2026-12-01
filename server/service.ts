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

const UNDO_DIRECT_RE = /^(?:帮我|请)?(?:撤销|撤回|回溯|还原|恢复)(?:上一步|刚才(?:的)?(?:操作|改动|课表|删(?:掉)?的课|删(?:掉)?的考试|删除))?[！!。.]*$|^undo$/i;

function coreFingerprint(d: AppData): string {
  return JSON.stringify({
    demo: d.demo,
    settings: d.settings,
    subscriptions: d.subscriptions,
    events: d.events,
    courses: d.courses,
    tasks: d.tasks,
    blocks: d.blocks,
    grades: d.grades,
    targets: d.targets,
    logs: d.logs,
  });
}

function opHistoryLabel(op: Op): string | null {
  switch (op.t) {
    case 'sound':
    case 'completeOnboarding':
      return null;
    case 'deleteTask':
      return '删除任务';
    case 'deleteEvent':
      return '删除日程/考试';
    case 'addCourse':
      return `添加周课：${op.course.title}`;
    case 'removeCourse':
      return '删除每周固定课';
    case 'importTimetable':
      return `导入课表（${op.courses.length} 节）`;
    case 'wipeSchoolClasses':
      return '清空全部校内课';
    case 'wipeTasks':
      return '清空全部任务';
    case 'wipe':
      return '彻底清空成空白';
    case 'resetDemo':
      return '重置为演示数据';
    case 'setCurriculum':
      return `切换课程体系：${op.curriculum.toUpperCase()}`;
    case 'removeSub':
      return '移除日历订阅';
    case 'importIcs':
      return `导入日历：${op.name}`;
    case 'moveBlock':
      return '调整任务时间';
    case 'complete':
      return '完成任务';
    case 'addGrade':
      return `记录成绩：${op.subject}`;
    case 'importGrades':
      return `导入成绩（${op.grades.length} 条）`;
    case 'importBundle': {
      const parts = [op.tasks.length ? `${op.tasks.length} 个作业` : '', op.grades.length ? `${op.grades.length} 条成绩` : ''].filter(Boolean);
      return `ManageBac 导入（${parts.join(' + ') || '批量'}）`;
    }
    case 'deleteGrade':
      return '删除成绩记录';
    case 'settings':
      return '修改设置';
    default:
      return `操作：${op.t}`;
  }
}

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
      const before = this.data();
      const beforeFp = coreFingerprint(before);
      const r = applyOp(before, op, this.env());
      if (!r.error) {
        const label = opHistoryLabel(op);
        if (label && coreFingerprint(r.data) !== beforeFp) {
          this.store.pushHistory(label, before, this.clock());
        }
        this.store.saveData(r.data);
      }
      return { ...r, rev: this.store.rev };
    });
  }

  private applyUndoSteps(cur: AppData, steps: number, targetId?: string): { data: AppData; restoredLabel: string } | null {
    let entry = null;
    if (targetId) {
      entry = this.store.popHistory(targetId);
    } else {
      for (let i = 0; i < Math.max(1, steps); i++) {
        const popped = this.store.popHistory();
        if (!popped) break;
        entry = popped;
      }
    }
    if (!entry) return null;
    const restored: AppData = {
      ...entry.data,
      messages: cur.messages,
      usage: cur.usage,
    };
    return { data: replan(restored, this.clock()), restoredLabel: entry.label };
  }

  undo(targetId?: string) {
    return this.serial(() => {
      const cur = this.data();
      const res = this.applyUndoSteps(cur, 1, targetId);
      if (!res) return { data: cur, error: '没有可撤销的历史记录了', rev: this.store.rev };
      this.store.saveData(res.data);
      return { data: res.data, message: `↩ 已撤销「${res.restoredLabel}」，课表和日程已恢复`, rev: this.store.rev };
    });
  }

  chat(text: string, channel: 'app' | 'wechat', sender: string | null): Promise<ChatOutcome & { rev: number }> {
    return this.serial(async () => {
      const now = this.clock();
      const before = this.data();
      // Instant local undo for direct rollback commands (0 AI latency, works even offline/without key)
      if (UNDO_DIRECT_RE.test(text.trim())) {
        const u = this.applyUndoSteps(before, 1);
        const next = u ? u.data : { ...before, messages: [...before.messages] };
        const reply = u ? `↩️ 已回溯到「${u.restoredLabel}」之前的状态，课表和任务已恢复。` : '目前没有可回溯的历史记录了。';
        next.messages = [
          ...next.messages,
          { id: uid('m_'), role: 'user' as const, text, channel, sender, ts: now.toISOString(), parser: null },
          { id: uid('m_'), role: 'assistant' as const, text: reply, channel, sender: null, ts: new Date(now.getTime() + 1).toISOString(), parser: 'rules' as const },
        ].slice(-80);
        this.store.saveData(next);
        return { data: next, reply, parser: 'rules', intents: [{ type: 'undo', steps: 1 }], rev: this.store.rev };
      }

      const beforeFp = coreFingerprint(before);
      const { ai, off } = makeAi(this.store);
      const r = await handleMessage(before, text, { now, channel, sender, ai });

      // If AI parsed an explicit undo intent (e.g. "哎呀刚才删错了，把物理课恢复回来")
      const undoIntent = r.intents.find((i): i is Extract<(typeof r.intents)[number], { type: 'undo' }> => i.type === 'undo');
      if (undoIntent) {
        const u = this.applyUndoSteps(before, undoIntent.steps ?? 1);
        const next = u ? u.data : r.data;
        const reply = u ? `↩️ 已回溯到「${u.restoredLabel}」之前的状态，课表和任务已恢复。` : '目前没有可回溯的历史记录了。';
        next.messages = [
          ...before.messages,
          { id: uid('m_'), role: 'user' as const, text, channel, sender, ts: now.toISOString(), parser: null },
          { id: uid('m_'), role: 'assistant' as const, text: reply, channel, sender: null, ts: new Date(now.getTime() + 1).toISOString(), parser: r.parser },
        ].slice(-80);
        this.store.saveData(next);
        return { ...r, data: next, reply, note: r.note ?? off, rev: this.store.rev };
      }

      if (coreFingerprint(r.data) !== beforeFp) {
        this.store.pushHistory(`对话：${text.trim().slice(0, 22)}`, before, now);
      }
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
