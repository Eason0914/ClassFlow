import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppData, Block, CalEvent, Stroke } from '../../artifact/src/model.ts';
import { clone, replan } from '../../artifact/src/engine.ts';
import type { Op } from '../../artifact/src/ops.ts';
import { addDays, fmtDate, sameDay, startOfDay, startOfWeek } from '../../server/time.ts';
import type { Backend, ServerInfo } from './backend.ts';
import { DoodleLayer } from '../../artifact/src/components/Doodle.tsx';
import { BlockModal, elapsedMin, EventModal, FocusCard, MoodModal, Toast, type FocusState } from '../../artifact/src/components/Modals.tsx';
import { SettingsModal, type AuthControls, type ServerControls, type SettingsActions } from '../../artifact/src/components/Settings.tsx';
import { TimetableImportModal } from '../../artifact/src/components/TimetableImportModal.tsx';
import { GradeImportModal } from '../../artifact/src/components/GradeImportModal.tsx';
import { OnboardingModal } from '../../artifact/src/components/OnboardingModal.tsx';
import { pageTurn, setSound, stamp, tick } from '../../artifact/src/lib/sfx.ts';
import { DayPoster, isoWeek, SidePanel, WeekStrip } from './schedule.tsx';
import { GradeTiles, TimeReport } from './grades.tsx';
import { Letters } from './letters.tsx';

type Section = 'schedule' | 'grades';
type Modal =
  | { kind: 'block'; id: string }
  | { kind: 'event'; ev: CalEvent }
  | { kind: 'settings' }
  | { kind: 'importTimetable' }
  | { kind: 'importGrades' }
  | { kind: 'onboarding' }
  | { kind: 'mood'; minutes: number; taskId: string }
  | null;
const MARKERS = [
  { name: '荧光粉', c: '#ff48b0' },
  { name: '钴蓝', c: '#3255a4' },
  { name: '柠檬黄', c: '#ffe800' },
  { name: '黑', c: '#1d1a19' },
];

const ls = {
  get(k: string) {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set(k: string, v: string | null) {
    try {
      if (v === null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch {
      /* ignore */
    }
  },
};

function useWide() {
  const [w, setW] = useState(() => window.innerWidth);
  useEffect(() => {
    const on = () => setW(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return w;
}

export function App({ backend, auth }: { backend: Backend; auth?: AuthControls }) {
  const vw = useWide();
  const [data, setData] = useState<AppData>(() => backend.initial());
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [doodles, setDoodles] = useState<Record<string, Stroke[]>>({});
  const [now, setNow] = useState(() => new Date());
  const [section, setSection] = useState<Section>('schedule');
  const [week, setWeek] = useState(0);
  const [selDay, setSelDay] = useState<Date>(() => startOfDay(new Date()));
  const [modal, setModal] = useState<Modal>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [tool, setTool] = useState<'crayon' | 'eraser' | null>(null);
  const [color, setColor] = useState(MARKERS[0].c);
  const [lettersOpen, setLettersOpen] = useState(false);
  const [aiAvailable, setAiAvailable] = useState<boolean | null>(null);
  const [persistMode, setPersistMode] = useState('memory');
  const [gradeSel, setGradeSel] = useState<string | null>(null);
  const [justDone, setJustDone] = useState<Set<string>>(new Set());
  const [focus, setFocus] = useState<FocusState | null>(() => {
    try {
      return JSON.parse(ls.get('classflow.focus') ?? 'null');
    } catch {
      return null;
    }
  });
  const [tickNow, setTickNow] = useState(Date.now());
  const dataRef = useRef(data);
  dataRef.current = data;

  const say = (t: string) => {
    setToast(t);
    setTimeout(() => setToast((x) => (x === t ? null : x)), 3200);
  };

  useEffect(() => {
    let live = true;
    let unwatch: (() => void) | undefined;
    (async () => {
      try {
        const r = await backend.load();
        if (!live) return;
        setPersistMode(r.persistMode);
        setDoodles(r.doodles);
        if (r.server) setServerInfo(r.server);
        if (r.data) {
          setData(r.data);
          if (r.data.settings?.needsOnboarding) setModal({ kind: 'onboarding' });
        }
      } catch (e: any) {
        say(`读取数据失败：${e?.message ?? e}`);
      }
      unwatch = backend.watch?.((d, info) => {
        setData(d);
        setServerInfo(info);
      });
    })();
    backend.aiAvailable().then((a) => live && setAiAvailable(a)).catch(() => live && setAiAvailable(false));
    return () => {
      live = false;
      unwatch?.();
    };
  }, []);
  useEffect(() => setSound(data.settings.sound), [data.settings.sound]);
  useEffect(() => {
    const t = setInterval(() => {
      const n = new Date();
      setNow(n);
      if (backend.mode === 'artifact') setData((d) => replan(clone(d), n));
    }, 5 * 60_000);
    const m = setInterval(() => setNow(new Date()), 30_000);
    return () => {
      clearInterval(t);
      clearInterval(m);
    };
  }, []);
  useEffect(() => {
    ls.set('classflow.focus', focus ? JSON.stringify(focus) : null);
    if (!focus?.running) return;
    const t = setInterval(() => setTickNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [focus]);

  const markDone = (taskId: string) => {
    tick();
    stamp();
    setJustDone((s) => new Set(s).add(taskId));
    setTimeout(() => setJustDone((s) => { const n = new Set(s); n.delete(taskId); return n; }), 2500);
  };
  const run = async (op: Op, quiet = false) => {
    try {
      const r = await backend.op(dataRef.current, op);
      if (r.error) {
        say(`⚠️ ${r.error}`);
        return r.error;
      }
      setData(r.data);
      if (r.server) setServerInfo(r.server);
      if (r.message && !quiet) say(r.message);
      return null;
    } catch (e: any) {
      say(`⚠️ ${e?.message ?? e}`);
      return String(e?.message ?? e);
    }
  };
  const sendChat = async (text: string, channel: 'app' | 'wechat' = 'app', sender: string | null = null) => {
    setBusy(true);
    try {
      const r = await backend.chat(dataRef.current, text, channel, sender);
      setData(r.data);
      if (r.server) setServerInfo(r.server);
      if (r.intents.some((i) => i.type === 'grade')) stamp();
      if (r.note) say(r.note);
      return r;
    } catch (e: any) {
      say(`⚠️ ${e?.message ?? e}`);
      throw e;
    } finally {
      setBusy(false);
    }
  };
  const undo = async (id?: string) => {
    if (!backend.server) return '当前模式不支持回溯';
    try {
      const r = await backend.server.undo(id);
      if (r.error) {
        say(`⚠️ ${r.error}`);
        return r.error;
      }
      setData(r.data);
      if (r.server) setServerInfo(r.server);
      if (r.message) say(r.message);
      return null;
    } catch (e: any) {
      const msg = e?.message ?? String(e);
      say(`⚠️ ${msg}`);
      return msg;
    }
  };

  const act: SettingsActions = {
    updateSettings: (settings) => void run({ t: 'settings', settings }, true),
    importIcs: (name, kind, text) => run({ t: 'importIcs', name, kind, text }),
    resyncDemo: () => void run({ t: 'resyncDemo' }),
    removeSub: (id) => void run({ t: 'removeSub', id }),
    addCourse: (course) => void run({ t: 'addCourse', course }),
    removeCourse: (id) => void run({ t: 'removeCourse', id }),
    simulateWechat: async (sender, secret, text) => {
      if (backend.server) {
        const r = await backend.server.testWebhook(sender, secret, text);
        const st = await backend.load();
        if (st.data) setData(st.data);
        return r;
      }
      const S = dataRef.current.settings.wechat;
      if (secret !== S.secret) return { status: 401, body: { ok: false, error: 'x-classflow-secret 不匹配' } };
      if (!S.whitelist.includes(sender.trim())) return { status: 403, body: { ok: false, error: `发送者「${sender}」不在白名单，已忽略` } };
      const r = await sendChat(text, 'wechat', sender.trim());
      return { status: 200, body: { ok: true, parser: r.parser, intents: r.intents.map((i) => i.type), reply: r.reply } };
    },
    exportIcs: () => backend.exportIcs(dataRef.current),
    saveIcs: async () => {
      const claude = (window as any).claude;
      const dl = claude?.use ? await claude.use('downloads') : null;
      if (!dl) throw new Error('这个视图不支持保存文件，请用「复制 .ics 内容」');
      await dl.save({ filename: 'classflow-calendar.txt', data: await backend.exportIcs(dataRef.current) });
      return '✓ 已保存。把扩展名改成 .ics 后双击即可导入 Apple / Google 日历';
    },
    backup: async () => {
      const json = await backend.backup(dataRef.current, doodles);
      const name = `classflow-backup-${new Date().toISOString().slice(0, 10)}.json`;
      if (backend.mode === 'server') {
        const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        return `✓ 已导出 ${name}`;
      }
      const claude = (window as any).claude;
      const dl = claude?.use ? await claude.use('downloads') : null;
      if (!dl) return '这个视图不支持保存文件';
      try {
        await dl.save({ filename: name, data: json });
        return `✓ 已导出 ${name}`;
      } catch (e: any) {
        return e?.code === 'declined' ? '已取消' : `没能保存：${e?.message ?? e}`;
      }
    },
    restore: async (json) => {
      try {
        const r = await backend.restore(json);
        setData(r.data);
        setDoodles(r.doodles);
        setSection('schedule');
        setWeek(0);
        setSelDay(startOfDay(new Date()));
        return `✓ ${r.message ?? '已恢复'}`;
      } catch (e: any) {
        return `⚠️ ${e?.message ?? e}`;
      }
    },
    resetDemo: async () => {
      const e = await run({ t: 'resetDemo' });
      if (e) return;
      setModal(null);
      setSection('schedule');
      setWeek(0);
      setSelDay(startOfDay(new Date()));
    },
    wipe: async () => {
      const e = await run({ t: 'wipe' });
      if (e) return;
      setDoodles({});
      Object.keys(doodles).forEach((k) => backend.saveDoodle(k, []));
      setModal(null);
    },
    wipeTasks: () => void run({ t: 'wipeTasks' }),
    wipeSchoolClasses: () => void run({ t: 'wipeSchoolClasses' }),
    setCurriculum: (curriculum) => void run({ t: 'setCurriculum', curriculum }),
    openTimetableImport: backend.server ? () => setModal({ kind: 'importTimetable' }) : undefined,
  };
  const serverControls: ServerControls | undefined =
    backend.server && serverInfo
      ? {
          info: serverInfo,
          auth,
          addSubscription: async (name, kind, url) => {
            try {
              const r = await backend.server!.addSubscription(name, kind, url);
              if (r.error) return r.error;
              setData(r.data);
              return null;
            } catch (e: any) {
              return e?.message ?? String(e);
            }
          },
          syncAll: async () => {
            try {
              const r = await backend.server!.syncAll();
              setData(r.data);
              return r.error ?? null;
            } catch (e: any) {
              return e?.message ?? String(e);
            }
          },
          save: async (patch) => {
            const next = await backend.server!.saveSettings(patch);
            setServerInfo(next);
            setAiAvailable(next.provider !== 'none' && (next.provider === 'gemini' ? next.keySet.gemini : next.keySet.openai));
          },
          undo,
        }
      : undefined;

  const weekStart = useMemo(() => addDays(startOfWeek(now), 7 * week), [now.toDateString(), week]);
  const goWeek = (w: number) => {
    pageTurn();
    setWeek(w);
    const ws = addDays(startOfWeek(now), 7 * w);
    setSelDay(w === 0 ? startOfDay(now) : addDays(ws, (selDay.getDay() + 6) % 7));
  };
  const goSection = (s: Section) => {
    if (s === section) return;
    pageTurn(true);
    setTool(null);
    setSection(s);
  };
  const doodleKey = section === 'schedule' ? `riso-${fmtDate(weekStart)}` : 'riso-grades';

  const focusTask = focus ? data.tasks.find((t) => t.id === focus.taskId) : undefined;
  const focusCard = focus ? (
    <FocusCard
      focus={focus}
      task={focusTask}
      now={tickNow}
      onPause={() => setFocus(focus.running ? { ...focus, running: false, accMs: focus.accMs + (Date.now() - focus.startedAt) } : { ...focus, running: true, startedAt: Date.now() })}
      onStop={() => setModal({ kind: 'mood', minutes: elapsedMin(focus), taskId: focus.taskId })}
    />
  ) : null;

  const toggleTask = (taskId: string) => {
    markDone(taskId);
    void run({ t: 'complete', taskId }, true);
  };

  const aiName = backend.mode === 'server' ? (serverInfo?.provider === 'openai' ? serverInfo.openaiModel : serverInfo?.geminiModel ?? 'AI') : 'Claude';
  const aiLabel = data.settings.ai.mode === 'rules' ? '本地规则解析' : aiAvailable ? `${aiName} 解析 · 规则兜底` : aiAvailable === false ? `本地规则（${backend.mode === 'server' ? '未配置 API Key' : 'Claude 不可用'}）` : '检查 AI…';
  const wideLetters = vw >= 1240;
  const desktop = !!serverInfo?.desktop;
  const wechatEnabled = serverInfo?.wechatEnabled;
  const curriculum = data.settings.curriculum ?? (serverInfo?.cloud ? 'ap' : 'ib');
  const isAp = curriculum === 'ap';
  const letters = (drawer: boolean) => (
    <Letters
      messages={data.messages}
      busy={busy}
      aiLabel={aiLabel}
      onSend={(t) => void sendChat(t)}
      drawer={drawer}
      onClose={() => setLettersOpen(false)}
      desktop={desktop}
      wechatEnabled={wechatEnabled}
      curriculum={curriculum}
    />
  );

  const modalEl = (() => {
    if (!modal) return null;
    if (modal.kind === 'settings') return <SettingsModal data={data} persistMode={persistMode} aiAvailable={aiAvailable} onClose={() => setModal(null)} act={act} server={serverControls} />;
    if (modal.kind === 'onboarding')
      return (
        <OnboardingModal
          data={data}
          username={auth?.username}
          canImportTimetable={!!backend.server}
          onFinish={({ curriculum: cur, sleepStart, wakeTime, openImport }) => {
            void run({ t: 'completeOnboarding', curriculum: cur, sleepStart, wakeTime }, true);
            setModal(openImport && backend.server ? { kind: 'importTimetable' } : null);
          }}
        />
      );
    if (modal.kind === 'importTimetable')
      return backend.server ? (
        <TimetableImportModal
          subjects={data.settings.subjects.map((s) => s.name)}
          parseTimetable={(input) => backend.server!.parseTimetable(input)}
          onImport={async (replaceSchool, courses) => run({ t: 'importTimetable', replaceSchool, courses })}
          onClose={() => setModal(null)}
        />
      ) : null;
    if (modal.kind === 'importGrades')
      return backend.server ? (
        <GradeImportModal
          subjects={data.settings.subjects.map((s) => s.name)}
          parseGrades={(input) => backend.server!.parseGrades(input)}
          onImport={async ({ replace, dedupe, grades }) => {
            const err = await run({ t: 'importGrades', replace, dedupe, grades });
            if (!err) {
              stamp();
              setSection('grades');
              if (grades[0]?.subject) setGradeSel(grades[0].subject);
            }
            return err;
          }}
          onClose={() => setModal(null)}
        />
      ) : null;
    if (modal.kind === 'event')
      return (
        <EventModal
          ev={modal.ev}
          data={data}
          onClose={() => setModal(null)}
          onDelete={() => {
            if (modal.ev.source.startsWith('course:')) void run({ t: 'removeCourse', id: modal.ev.source.slice('course:'.length) });
            else void run({ t: 'deleteEvent', eventId: modal.ev.id });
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
            if (finish) markDone(modal.taskId);
            else stamp();
            void run(finish ? { t: 'complete', taskId: modal.taskId, actualMin: min, mood, source: 'timer' } : { t: 'partial', taskId: modal.taskId, minutes: min, mood }, true);
            setFocus(null);
            setModal(null);
            say(finish ? '已完成并记入耗时，估时校准已更新' : `记了 ${min} 分钟，剩下的已重新排进日程`);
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
          void run({ t: 'moveBlock', blockId: block.id, start: s.toISOString(), end: e.toISOString() });
          setModal(null);
        }}
        onLock={(locked) => {
          void run({ t: 'lockBlock', blockId: block.id, locked });
          setModal(null);
        }}
        onComplete={() => {
          markDone(block.taskId);
          void run({ t: 'complete', taskId: block.taskId }, true);
          setModal(null);
        }}
        onFocus={() => {
          setFocus({ taskId: block.taskId, startedAt: Date.now(), accMs: 0, running: true });
          setModal(null);
          setSection('schedule');
          say('专注计时开始，计时卡在 P0 栏下方');
        }}
        onDelete={() => {
          void run({ t: 'deleteTask', taskId: block.taskId });
          setModal(null);
        }}
      />
    );
  })();

  const strokes = doodles[doodleKey] ?? [];
  return (
    <div className="press">
      <span className="crop tl" />
      <span className="crop tr" />
      <span className="crop bl" />
      <span className="crop br" />
      <div className="wrap">
        <header className="mast">
          <div className="logo" aria-label="ClassFlow">
            <span className="l1">CLASSFLOW</span>
            <span className="l2" aria-hidden="true">
              CLASSFLOW
            </span>
          </div>
          <div className="mast-mid">
            <div className="kicker">{isAp ? 'AP × SAT' : 'IB × SAT'} 学生周报 · 孔版印刷 · VOL.{isoWeek(weekStart)}</div>
            <div className="mast-title">{isAp ? '把 AP 课表、作业 DDL、校外课和一句话待办印成一张周报' : '把 ManageBac、SAT 课和一句话待办印成一张周报'}</div>
            <div className="colorbar" aria-hidden="true">
              {['var(--yellow)', 'var(--orange)', 'var(--green)', 'var(--blue)', 'var(--violet)', 'var(--pink)', 'var(--k)'].map((c) => (
                <i key={c} style={{ background: c }} />
              ))}
            </div>
          </div>
          <div>
            <div className="issue">
              {data.demo && (
                <>
                  <span className="demo-flag">演示数据</span>
                  <button
                    className="tool"
                    style={{ padding: '1px 7px', fontSize: 11, marginRight: 8 }}
                    onClick={() => {
                      if (window.confirm('一键清空所有演示任务、演示课表、DDL 和演示成绩？')) void act.wipe();
                    }}
                  >
                    一键清空演示
                  </button>
                </>
              )}
              {now.getFullYear()} · 第 {isoWeek(now)} 周 · {auth ? `${auth.username} · 云端独立空间` : persistMode === 'server' ? '本机服务器 · SQLite' : persistMode === 'db' ? '已存到你的私人空间' : persistMode === 'local' ? '已存在本浏览器' : '未保存'}
            </div>
            <div className="mast-tools" style={{ marginTop: 8 }}>
              <span className="markers" role="toolbar" aria-label="涂鸦马克笔">
                {MARKERS.map((m) => (
                  <button key={m.c} className={`marker${tool === 'crayon' && color === m.c ? ' on' : ''}`} style={{ background: m.c }} onClick={() => { if (tool === 'crayon' && color === m.c) setTool(null); else { setTool('crayon'); setColor(m.c); } }} aria-label={`${m.name}马克笔`} aria-pressed={tool === 'crayon' && color === m.c} title={`拿起${m.name}马克笔，在版面上涂鸦`} />
                ))}
                <button className={`marker eraser${tool === 'eraser' ? ' on' : ''}`} onClick={() => setTool(tool === 'eraser' ? null : 'eraser')} aria-label="橡皮" aria-pressed={tool === 'eraser'} title="橡皮" />
              </span>
              {tool && strokes.length > 0 && (
                <button className="tool" onClick={() => { setDoodles((d) => ({ ...d, [doodleKey]: [] })); backend.saveDoodle(doodleKey, []); }}>
                  清空涂鸦
                </button>
              )}
              {backend.server && (serverInfo?.history?.length ?? 0) > 0 && (
                <button
                  className="tool"
                  onClick={() => void undo()}
                  title={`撤销「${serverInfo!.history![0].label}」（共 ${serverInfo!.history!.length} 步可回溯）`}
                >
                  ↩ 撤销
                </button>
              )}
              {backend.server && (
                <>
                  <button className="tool" onClick={() => setModal({ kind: 'importTimetable' })}>
                    导入课表
                  </button>
                  <button className="tool" onClick={() => setModal({ kind: 'importGrades' })}>
                    导入成绩
                  </button>
                </>
              )}
              {data.subscriptions.some((s) => s.url.startsWith('demo://')) && (
                <button className="tool" onClick={act.resyncDemo}>
                  同步课表
                </button>
              )}
              <button className="tool" onClick={() => setModal({ kind: 'settings' })}>
                设置
              </button>
              <button className={`tool${data.settings.sound ? ' on' : ''}`} onClick={() => void run({ t: 'sound', on: !data.settings.sound }, true)} aria-pressed={data.settings.sound}>
                音效
              </button>
              {auth && (
                <button className="tool" onClick={() => void auth.logout()} title={`退出 ${auth.username}`}>
                  退出
                </button>
              )}
            </div>
          </div>
        </header>
        <nav className="sections" aria-label="版面">
          <button className={`sec${section === 'schedule' ? ' on' : ''}`} onClick={() => goSection('schedule')} aria-pressed={section === 'schedule'}>
            <span className="ltr">A</span>
            <span className="nm">日程版</span>
            <span className="pg">p.01–02</span>
          </button>
          <button className={`sec${section === 'grades' ? ' on' : ''}`} onClick={() => goSection('grades')} aria-pressed={section === 'grades'}>
            <span className="ltr">B</span>
            <span className="nm">学情版</span>
            <span className="pg">p.03–04</span>
          </button>
          {tool && <span className="kicker" style={{ alignSelf: 'center' }}>{tool === 'eraser' ? '在涂鸦上抹一下就擦掉 · 再点橡皮放下' : '直接在版面上圈注、画箭头 · 再点一次马克笔放下'}</span>}
        </nav>

        <div key={section === 'schedule' ? `s-${week}` : 'g'} className={`board feed${section === 'grades' ? ' grades' : ''}`} style={{ position: 'relative' }}>
          {section === 'schedule' ? (
            <>
              <DayPoster key={selDay.toDateString()} day={selDay} data={data} now={now} justDone={justDone} onBlock={(b: Block) => setModal({ kind: 'block', id: b.id })} onEvent={(e) => setModal({ kind: 'event', ev: e })} onToggle={toggleTask} />
              <div className="col-stack">
                <WeekStrip
                  weekStart={weekStart}
                  data={data}
                  now={now}
                  selected={selDay}
                  onSelect={(d) => {
                    if (!sameDay(d, selDay)) pageTurn();
                    setSelDay(startOfDay(d));
                  }}
                  onPrev={() => goWeek(week - 1)}
                  onNext={() => goWeek(week + 1)}
                  canPrev={week > -6}
                  canNext={week < 3}
                />
                <SidePanel data={data} now={now} onBlock={(b) => setModal({ kind: 'block', id: b.id })} onEvent={(e) => setModal({ kind: 'event', ev: e })} focusCard={focusCard} />
              </div>
            </>
          ) : (
            <>
              <GradeTiles
                data={data}
                selected={gradeSel}
                onSelect={setGradeSel}
                onTarget={(target) => void run({ t: 'target', target })}
                onAddGrade={(g) => {
                  stamp();
                  void run({ t: 'addGrade', ...g }, true);
                  setGradeSel(g.subject);
                }}
                onDeleteGrade={(gradeId) => void run({ t: 'deleteGrade', gradeId })}
                onOpenImport={backend.server ? () => setModal({ kind: 'importGrades' }) : undefined}
              />
              <TimeReport data={data} now={now} />
            </>
          )}
          {wideLetters && letters(false)}
          <div style={{ position: 'absolute', inset: 0, right: wideLetters ? 362 : 0, pointerEvents: tool ? 'auto' : 'none', zIndex: 20 }}>
            <DoodleLayer
              strokes={strokes}
              tool={tool}
              color={color}
              onChange={(s) => {
                setDoodles((d) => ({ ...d, [doodleKey]: s }));
                backend.saveDoodle(doodleKey, s);
              }}
            />
          </div>
        </div>
      </div>
      {!wideLetters && lettersOpen && letters(true)}
      {!wideLetters && !lettersOpen && (
        <button className="fab" onClick={() => setLettersOpen(true)} aria-label={desktop || wechatEnabled === false ? '打开对话框' : '打开投稿箱'}>
          {desktop || wechatEnabled === false ? '对话' : '投稿'}
        </button>
      )}
      {modalEl}
      {toast && <Toast text={toast} />}
    </div>
  );
}
