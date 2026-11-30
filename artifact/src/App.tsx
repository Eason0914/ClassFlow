import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppData, Block, CalEvent, Stroke, Subscription } from './model.ts';
import { emptyData } from './model.ts';
import { buildDemo, demoProvider } from './demo.ts';
import { clone, completeTask, handleMessage, logPartial, replan } from './engine.ts';
import { buildExport, parseIcsText } from './icsb.ts';
import { defaultTarget, scaleMax } from '../../server/subjects.ts';
import { addDays, fmtDate, startOfDay, startOfWeek, uid } from '../../server/time.ts';
import { Notebook, type View } from './components/Notebook.tsx';
import { SchedulePage } from './pages/Schedule.tsx';
import { GradesLeft, GradesRight } from './pages/Grades.tsx';
import { Pad, Tray } from './components/Pad.tsx';
import { DoodleLayer } from './components/Doodle.tsx';
import { BlockModal, elapsedMin, EventModal, FocusCard, MoodModal, Toast, type FocusState } from './components/Modals.tsx';
import { SettingsModal, type SettingsActions } from './components/Settings.tsx';
import { openPersist, type Persist } from './lib/persist.ts';
import { aiParse, getSample } from './lib/ai.ts';
import { pageTurn, setSound, stamp, tick, crayon } from './lib/sfx.ts';

type Modal = { kind: 'block'; id: string } | { kind: 'event'; ev: CalEvent } | { kind: 'settings' } | { kind: 'mood'; minutes: number; taskId: string } | null;
type Layout = { mode: 'full' | 'compact' | 'mobile'; scale: number };

const FULL_W = 1116 + 30 + 340;
const BOOK_W = 1116;
const STAGE_H = 46 + 40 + 796 + 92;
const WINDOW_FROM = -56;
const WINDOW_TO = 70;

function useLayout(): Layout {
  const calc = (): Layout => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (vw >= 1280) return { mode: 'full', scale: Math.min(1, (vw - 32) / FULL_W, Math.max(0.8, (vh - 16) / STAGE_H)) };
    if (vw >= 900) return { mode: 'compact', scale: Math.min(1, (vw - 32) / BOOK_W, Math.max(0.74, (vh - 16) / STAGE_H)) };
    return { mode: 'mobile', scale: 1 };
  };
  const [l, setL] = useState(calc);
  useEffect(() => {
    const on = () => setL(calc());
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return l;
}

const lsGet = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const lsSet = (k: string, v: string | null) => {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* ignore */
  }
};

function resyncDemoSubs(d: AppData, now: Date): AppData {
  for (const s of d.subscriptions) {
    if (!s.url.startsWith('demo://')) continue;
    const text = demoProvider(s.url, now);
    if (!text) continue;
    const evs = parseIcsText(text, s, d.settings.subjects, addDays(startOfDay(now), WINDOW_FROM), addDays(startOfDay(now), WINDOW_TO));
    d.events = d.events.filter((e) => e.source !== s.id).concat(evs);
    s.eventCount = evs.length;
    s.lastSync = now.toISOString();
    s.lastError = null;
  }
  return d;
}

export function App() {
  const layout = useLayout();
  const [data, setData] = useState<AppData>(() => buildDemo(new Date()));
  const [doodles, setDoodles] = useState<Record<string, Stroke[]>>({});
  const [now, setNow] = useState(() => new Date());
  const [view, setView] = useState<View>({ chapter: 'schedule', week: 0 });
  const [modal, setModal] = useState<Modal>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [tool, setTool] = useState<'crayon' | 'eraser' | null>(null);
  const [color, setColor] = useState('#c65b43');
  const [padOpen, setPadOpen] = useState(false);
  const [aiAvailable, setAiAvailable] = useState<boolean | null>(null);
  const [persistMode, setPersistMode] = useState('memory');
  const [gradeSel, setGradeSel] = useState<string | null>(null);
  const [justDone, setJustDone] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState<FocusState | null>(() => {
    try {
      return JSON.parse(lsGet('classflow.focus') ?? 'null');
    } catch {
      return null;
    }
  });
  const [tickNow, setTickNow] = useState(Date.now());
  const persist = useRef<Persist | null>(null);
  const dataRef = useRef(data);
  dataRef.current = data;

  // ---- fresh block ids (crayon-scribble entrance only for blocks that just appeared)
  const seen = useRef<Set<string>>(new Set());
  const fresh = useMemo(() => new Set(data.blocks.map((b) => b.id).filter((id) => !seen.current.has(id))), [data.blocks]);
  useEffect(() => {
    if (fresh.size) crayon(0.3);
    const t = setTimeout(() => data.blocks.forEach((b) => seen.current.add(b.id)), 2200);
    return () => clearTimeout(t);
  }, [data.blocks]);

  const commit = useCallback((d: AppData) => {
    setData(d);
    persist.current?.save(d);
  }, []);
  const say = (t: string) => {
    setToast(t);
    setTimeout(() => setToast((x) => (x === t ? null : x)), 3200);
  };

  // ---- boot: storage + AI availability
  useEffect(() => {
    let live = true;
    (async () => {
      const p = await openPersist();
      if (!live) return;
      persist.current = p;
      setPersistMode(p.mode);
      const { data: saved, doodles: dd } = await p.load();
      if (!live) return;
      setDoodles(dd);
      if (saved && saved.version === 1) {
        const n = new Date();
        let d = clone(saved);
        if (d.subscriptions.some((s) => s.url.startsWith('demo://') && (!s.lastSync || +n - +new Date(s.lastSync) > 12 * 3600_000))) d = resyncDemoSubs(d, n);
        setData(replan(d, n));
      }
    })();
    getSample().then((s) => live && setAiAvailable(!!s));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => setSound(data.settings.sound), [data.settings.sound]);
  useEffect(() => {
    const t = setInterval(() => {
      const n = new Date();
      setNow(n);
      setData((d) => replan(clone(d), n));
    }, 5 * 60_000);
    const m = setInterval(() => setNow(new Date()), 30_000);
    return () => {
      clearInterval(t);
      clearInterval(m);
    };
  }, []);
  useEffect(() => {
    lsSet('classflow.focus', focus ? JSON.stringify(focus) : null);
    if (!focus?.running) return;
    const t = setInterval(() => setTickNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [focus]);

  // ---- mutations
  const markDone = (taskId: string) => {
    tick();
    setJustDone((s) => new Set(s).add(taskId));
    setTimeout(() => setJustDone((s) => { const n = new Set(s); n.delete(taskId); return n; }), 2500);
  };
  const toggleTask = (taskId: string) => {
    const n = new Date();
    markDone(taskId);
    commit(completeTask(clone(data), taskId, n, null, null, 'manual'));
  };
  const sendChat = async (text: string, channel: 'app' | 'wechat' = 'app', sender: string | null = null) => {
    setBusy(true);
    try {
      const r = await handleMessage(dataRef.current, text, { now: new Date(), channel, sender, ai: aiAvailable ? aiParse : undefined });
      commit(r.data);
      if (r.intents.some((i) => i.type === 'grade')) stamp();
      if (r.note) say(r.note);
      return r;
    } finally {
      setBusy(false);
    }
  };

  const act: SettingsActions = {
    updateSettings: (s) => commit(replan({ ...clone(data), settings: s }, new Date())),
    importIcs: (name, kind, text) => {
      const n = new Date();
      const sub: Subscription = { id: uid('sub_'), name, url: `upload://${name}`, kind, lastSync: n.toISOString(), lastError: null, eventCount: 0 };
      try {
        const evs = parseIcsText(text, sub, data.settings.subjects, addDays(startOfDay(n), WINDOW_FROM), addDays(startOfDay(n), WINDOW_TO));
        if (!evs.length) return '文件里没有落在近 8 周 ~ 未来 10 周之内的事件';
        sub.eventCount = evs.length;
        const d = clone(data);
        d.subscriptions.push(sub);
        d.events.push(...evs);
        commit(replan(d, n));
        return null;
      } catch (e: any) {
        return e?.message ?? '解析失败';
      }
    },
    resyncDemo: () => {
      commit(replan(resyncDemoSubs(clone(data), new Date()), new Date()));
      say('演示订阅已同步');
    },
    removeSub: (id) => {
      const d = clone(data);
      d.subscriptions = d.subscriptions.filter((s) => s.id !== id);
      d.events = d.events.filter((e) => e.source !== id);
      commit(replan(d, new Date()));
    },
    addCourse: (c) => {
      const d = clone(data);
      d.courses.push(c);
      commit(replan(d, new Date()));
      say(`已加入每周固定课「${c.title}」`);
    },
    removeCourse: (id) => {
      const d = clone(data);
      d.courses = d.courses.filter((c) => c.id !== id);
      commit(replan(d, new Date()));
    },
    simulateWechat: async (sender, secret, text) => {
      const S = dataRef.current.settings.wechat;
      if (secret !== S.secret) return { status: 401, body: { ok: false, error: 'x-classflow-secret 不匹配' } };
      if (!S.whitelist.includes(sender.trim())) return { status: 403, body: { ok: false, error: `发送者「${sender}」不在白名单，已忽略（降低小号风控风险）` } };
      const r = await sendChat(text, 'wechat', sender.trim());
      return { status: 200, body: { ok: true, parser: r.parser, intents: r.intents.map((i) => i.type), reply: r.reply } };
    },
    exportIcs: () => buildExport(data.tasks, data.blocks, data.courses, data.events.filter((e) => e.source === 'manual'), new Date()),
    saveIcs: async () => {
      const claude = (window as any).claude;
      const dl = claude?.use ? await claude.use('downloads') : null;
      if (!dl) throw new Error('这个视图不支持保存文件，请用「复制 .ics 内容」');
      await dl.save({ filename: 'classflow-calendar.txt', data: act.exportIcs() });
      return '✓ 已保存。把扩展名改成 .ics 后双击即可导入 Apple / Google 日历';
    },
    resetDemo: () => {
      const d = buildDemo(new Date());
      d.settings = { ...d.settings, wechat: data.settings.wechat, sound: data.settings.sound };
      seen.current = new Set();
      commit(d);
      setModal(null);
      setView({ chapter: 'schedule', week: 0 });
      say('已换成一本新的演示手账');
    },
    wipe: () => {
      const d = emptyData();
      d.settings = { ...data.settings };
      commit(d);
      setDoodles({});
      Object.keys(doodles).forEach((k) => persist.current?.saveDoodle(k, []));
      setModal(null);
      say('已清空，去「课表订阅」导入你的 ManageBac 日历吧');
    },
  };

  // ---- rendering
  const weekStartOf = (v: View) => addDays(startOfWeek(now), 7 * v.week);
  const doodleKey = view.chapter === 'schedule' ? `sched-${fmtDate(weekStartOf(view))}` : 'grades';
  const focusTask = focus ? data.tasks.find((t) => t.id === focus.taskId) : undefined;
  const focusCard = focus ? (
    <FocusCard
      focus={focus}
      task={focusTask}
      now={tickNow}
      onPause={() => setFocus(focus.running ? { ...focus, running: false, accMs: focus.accMs + (Date.now() - focus.startedAt) } : { ...focus, running: true, startedAt: Date.now() })}
      onStop={() => {
        const m = elapsedMin(focus);
        setModal({ kind: 'mood', minutes: m, taskId: focus.taskId });
      }}
    />
  ) : null;

  const render = (v: View, side: 'left' | 'right') => {
    if (v.chapter === 'schedule')
      return (
        <SchedulePage
          side={side}
          weekStart={weekStartOf(v)}
          data={data}
          now={now}
          fresh={fresh}
          justDone={justDone}
          onBlock={(b: Block) => setModal({ kind: 'block', id: b.id })}
          onEvent={(e) => setModal({ kind: 'event', ev: e })}
          onToggle={toggleTask}
          focusCard={focusCard}
        />
      );
    return side === 'left' ? (
      <GradesLeft
        data={data}
        now={now}
        selected={gradeSel}
        onSelect={(s) => {
          setGradeSel(s);
          crayon(0.2);
        }}
        onTarget={(t) => {
          const d = clone(data);
          d.targets = d.targets.filter((x) => x.subject !== t.subject).concat(t);
          commit(replan(d, new Date()));
          say(`${t.subject} 目标分改为 ${t.target}`);
        }}
        onAddGrade={(g) => {
          const d = clone(data);
          const scale = g.max === 7 ? 'ib' : g.max === 1600 ? 'sat' : 'percent';
          d.grades.push({ id: uid('g_'), subject: g.subject, score: g.score, max: g.max, scale, date: new Date().toISOString(), note: g.note, source: 'manual' });
          if (!d.targets.some((t) => t.subject === g.subject)) d.targets.push({ subject: g.subject, target: defaultTarget(scale), scale });
          stamp();
          commit(replan(d, new Date()));
          setGradeSel(g.subject);
        }}
      />
    ) : (
      <GradesRight data={data} now={now} />
    );
  };

  const overlay = (
    <DoodleLayer
      strokes={doodles[doodleKey] ?? []}
      tool={tool}
      color={color}
      onChange={(s) => {
        setDoodles((d) => ({ ...d, [doodleKey]: s }));
        persist.current?.saveDoodle(doodleKey, s);
      }}
    />
  );

  const notebook = (
    <Notebook
      view={view}
      mobile={layout.mode === 'mobile'}
      render={render}
      onView={(v) => {
        setTool(null);
        setView(v);
      }}
      overlay={overlay}
      canPrev={view.week > -6}
      canNext={view.week < 3}
    />
  );

  const aiLabel = data.settings.ai.mode === 'rules' ? '本地规则解析' : aiAvailable ? 'Claude 解析 · 本地规则兜底' : aiAvailable === false ? '本地规则解析（Claude 不可用）' : '检查 AI 中…';
  const pad = (drawer: boolean) => <Pad messages={data.messages} busy={busy} aiLabel={aiLabel} onSend={(t) => void sendChat(t)} drawer={drawer} onClose={() => setPadOpen(false)} />;

  const shelf = (
    <div className="shelf">
      <div className="brand">
        <b>ClassFlow</b>
        <span>IB × SAT 智能日程手账</span>
      </div>
      <div className="tags">
        {data.demo && <span className="tray-note" style={{ fontSize: 15 }}>演示手账 · 示例数据</span>}
        <button className="tag" onClick={() => act.resyncDemo()} disabled={!data.subscriptions.some((s) => s.url.startsWith('demo://'))} title="同步 ManageBac 订阅">
          同步课表
        </button>
        <button className="tag" onClick={() => setModal({ kind: 'settings' })}>
          设置
        </button>
        <button className={`tag${data.settings.sound ? ' on' : ''}`} onClick={() => commit({ ...data, settings: { ...data.settings, sound: !data.settings.sound } })} aria-pressed={data.settings.sound}>
          {data.settings.sound ? '音效 开' : '音效 关'}
        </button>
      </div>
    </div>
  );

  const tray = <Tray tool={tool} color={color} onPick={(t, c) => { setTool(t); if (c) setColor(c); }} onClear={() => { setDoodles((d) => ({ ...d, [doodleKey]: [] })); persist.current?.saveDoodle(doodleKey, []); }} count={(doodles[doodleKey] ?? []).length} />;

  const modalEl = (() => {
    if (!modal) return null;
    if (modal.kind === 'settings') return <SettingsModal data={data} persistMode={persistMode} aiAvailable={aiAvailable} onClose={() => setModal(null)} act={act} />;
    if (modal.kind === 'event')
      return (
        <EventModal
          ev={modal.ev}
          data={data}
          onClose={() => setModal(null)}
          onDelete={() => {
            const d = clone(data);
            d.events = d.events.filter((e) => e.id !== modal.ev.id);
            commit(replan(d, new Date()));
            setModal(null);
          }}
        />
      );
    if (modal.kind === 'mood')
      return (
        <MoodModal
          task={data.tasks.find((t) => t.id === modal.taskId)}
          minutes={modal.minutes}
          onClose={() => setModal(null)}
          onSave={(min, mood, finish) => {
            const n = new Date();
            stamp();
            if (finish) markDone(modal.taskId);
            commit(finish ? completeTask(clone(data), modal.taskId, n, min, mood, 'timer') : logPartial(clone(data), modal.taskId, n, min, mood));
            setFocus(null);
            setModal(null);
            say(finish ? '已划掉并记入耗时，估时校准已更新' : `记了 ${min} 分钟，剩下的已重新排进日程`);
          }}
        />
      );
    const block = data.blocks.find((b) => b.id === modal.id);
    if (!block) return null;
    return (
      <BlockModal
        data={data}
        block={block}
        onClose={() => setModal(null)}
        onMove={(s, e) => {
          const d = clone(data);
          const b = d.blocks.find((x) => x.id === block.id)!;
          b.start = s.toISOString();
          b.end = e.toISOString();
          b.locked = true;
          b.reason = `你手动放在这里并锁定 · ${b.reason.split(' · ').slice(-1)[0]}`;
          commit(replan(d, new Date()));
          setModal(null);
          say('已改时间并锁定，其余任务块已自动让开');
        }}
        onLock={(locked) => {
          const d = clone(data);
          d.blocks.find((x) => x.id === block.id)!.locked = locked;
          commit(replan(d, new Date()));
          setModal(null);
          say(locked ? '已锁定，重排时不会动它' : '已解锁，交给排程重新安排');
        }}
        onComplete={() => {
          markDone(block.taskId);
          commit(completeTask(clone(data), block.taskId, new Date(), null, null, 'manual'));
          setModal(null);
        }}
        onFocus={() => {
          setFocus({ taskId: block.taskId, startedAt: Date.now(), accMs: 0, running: true });
          setModal(null);
          if (view.chapter !== 'schedule' || view.week !== 0) setView({ chapter: 'schedule', week: 0 });
          say('沙漏开始了，卡片贴在日程右页');
        }}
        onDelete={() => {
          const d = clone(data);
          d.tasks = d.tasks.filter((t) => t.id !== block.taskId);
          d.blocks = d.blocks.filter((b) => b.taskId !== block.taskId);
          commit(replan(d, new Date()));
          setModal(null);
        }}
      />
    );
  })();

  if (layout.mode === 'mobile') {
    return (
      <div className="desk mobile">
        {shelf}
        {notebook}
        {padOpen && pad(true)}
        {!padOpen && (
          <button className="pad-fab" onClick={() => setPadOpen(true)} aria-label="打开微信口袋便签">
            便签
          </button>
        )}
        {modalEl}
        {toast && <Toast text={toast} />}
      </div>
    );
  }
  const natW = layout.mode === 'full' ? FULL_W : BOOK_W;
  return (
    <div className="desk">
      <div className="stage-wrap" style={{ width: natW * layout.scale, height: STAGE_H * layout.scale }}>
        <div className="stage" style={{ width: natW, transform: `scale(${layout.scale})` }}>
          {shelf}
          <div className="book-row">
            <div>
              {notebook}
              {tray}
            </div>
            {layout.mode === 'full' && pad(false)}
          </div>
        </div>
      </div>
      {layout.mode === 'compact' && padOpen && pad(true)}
      {layout.mode === 'compact' && !padOpen && (
        <button className="pad-fab" onClick={() => setPadOpen(true)} aria-label="打开微信口袋便签">
          便签
        </button>
      )}
      {modalEl}
      {toast && <Toast text={toast} />}
    </div>
  );
}

void pageTurn;
void scaleMax;
