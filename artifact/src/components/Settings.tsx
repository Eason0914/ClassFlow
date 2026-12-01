import React, { useRef, useState } from 'react';
import type { AppData, ExternalCourse, Subscription } from '../model.ts';
import type { AppSettings } from '../model.ts';
import type { Curriculum, TimeRange } from '../../../shared/types.ts';
import { Card } from './Modals.tsx';
import { CRAYON, Wax } from './bits.tsx';
import { shortName } from '../pages/Grades.tsx';
import { uid, WEEKDAY_ZH } from '../../../server/time.ts';
import { ensureSubjectsForNames } from '../../../server/subjects.ts';

type Tab = 'subs' | 'courses' | 'routine' | 'ai' | 'wechat' | 'data' | 'account';

export interface AuthControls {
  username: string;
  changePassword: (oldPassword: string, newPassword: string) => Promise<string | null>;
  logout: () => Promise<void>;
}

export interface SettingsActions {
  updateSettings: (s: AppSettings) => void;
  importIcs: (name: string, kind: Subscription['kind'], text: string) => string | null | Promise<string | null>; // returns error
  resyncDemo: () => void;
  removeSub: (id: string) => void;
  addCourse: (c: ExternalCourse) => void;
  removeCourse: (id: string) => void;
  simulateWechat: (sender: string, secret: string, text: string) => Promise<{ status: number; body: unknown }>;
  exportIcs: () => string | Promise<string>;
  saveIcs: () => Promise<string>;
  resetDemo: () => void;
  wipe: () => void;
  wipeTasks?: () => void;
  wipeSchoolClasses?: () => void;
  setCurriculum?: (c: Curriculum) => void;
  openTimetableImport?: () => void;
  /** returns a status line */
  backup?: () => Promise<string>;
  restore?: (json: string) => Promise<string>;
}

/** Extra controls that only exist when the local server is running. */
export interface ServerControls {
  info: {
    desktop?: boolean;
    cloud?: boolean;
    wechatEnabled?: boolean;
    calendarSubscribe?: boolean;
    username?: string;
    provider: 'gemini' | 'openai' | 'none';
    geminiModel: string;
    geminiThinking?: 'auto' | 'low' | 'medium' | 'high';
    openaiBaseUrl: string;
    openaiModel: string;
    keySet: { gemini: boolean; openai: boolean };
    personalKeySet?: { gemini: boolean; openai: boolean };
    sharedAi?: { available: boolean; active: boolean; baseUrl: string; model: string; budgetCapUsd: number | null };
    budgetUsd: number;
    effectiveBudgetUsd?: number;
    month: { calls: number; tokensIn: number; tokensOut: number; costUsd: number };
    exportPath: string;
    syncIntervalMin: number;
    history?: { id: string; ts: string; label: string }[];
    wechat: { secret: string; whitelist: string[]; webhookPath: string };
  };
  auth?: AuthControls;
  addSubscription: (name: string, kind: Subscription['kind'], url: string) => Promise<string | null>;
  syncAll: () => Promise<string | null>;
  save: (patch: Record<string, unknown>) => Promise<void>;
  undo?: (id?: string) => Promise<string | null>;
}

const rangesToText = (r: TimeRange[]) => r.map((x) => `${x.start}-${x.end}`).join(', ');
function textToRanges(t: string): TimeRange[] | null {
  const parts = t.split(/[,，;；\s]+/).filter(Boolean);
  const out: TimeRange[] = [];
  for (const p of parts) {
    const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(p);
    if (!m) return null;
    out.push({ start: `${m[1].padStart(2, '0')}:${m[2]}`, end: `${m[3].padStart(2, '0')}:${m[4]}` });
  }
  return out;
}

export function SettingsModal({ data, persistMode, aiAvailable, onClose, act, initialTab, server }: { data: AppData; persistMode: string; aiAvailable: boolean | null; onClose: () => void; act: SettingsActions; initialTab?: Tab; server?: ServerControls }) {
  const [tab, setTab] = useState<Tab>(initialTab ?? 'subs');
  const S = data.settings;
  const tabs = ([
    ['subs', '课表导入 & 订阅'],
    ['courses', '周课 & 科目'],
    ['routine', '作息偏好'],
    ['ai', 'AI 解析与额度'],
    ['wechat', '微信桥接'],
    ['data', '日历导出 & 数据'],
    ['account', '账号'],
  ] as [Tab, string][]).filter(([k]) => {
    if (k === 'wechat') return server?.info.wechatEnabled !== false;
    if (k === 'account') return !!server?.auth;
    return true;
  });
  return (
    <Card title="设置" onClose={onClose} wide>
      <div className="ctabs" role="tablist">
        {tabs.map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={`ctab${tab === k ? ' on' : ''}`} onClick={() => setTab(k)}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'subs' && <SubsTab data={data} act={act} server={server} />}
      {tab === 'courses' && <CoursesTab data={data} act={act} />}
      {tab === 'routine' && <RoutineTab s={S} act={act} />}
      {tab === 'ai' && (server ? <ServerAiTab data={data} act={act} server={server} /> : <AiTab data={data} act={act} aiAvailable={aiAvailable} />)}
      {tab === 'wechat' && <WechatTab s={S} act={act} server={server} />}
      {tab === 'data' && <DataTab data={data} act={act} persistMode={persistMode} server={server} />}
      {tab === 'account' && server?.auth && <AccountTab auth={server.auth} />}
    </Card>
  );
}

function SubsTab({ data, act, server }: { data: AppData; act: SettingsActions; server?: ServerControls }) {
  const [name, setName] = useState('ManageBac · Timetable');
  const [kind, setKind] = useState<Subscription['kind']>('timetable');
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const run = async (t: string) => {
    const err = await act.importIcs(name.trim() || 'ManageBac', kind, t);
    setMsg(err ? `⚠️ ${err}` : '✓ 已导入，RRULE 周期课已全部展开，排程已更新');
    if (!err) setText('');
  };
  return (
    <section>
      {act.openTimetableImport && (
        <div style={{ border: '2px solid var(--k)', padding: '12px 14px', marginBottom: 14, background: 'rgba(255,232,0,.18)' }}>
          <h5 style={{ marginTop: 0 }}>📸 截图 / PDF 一键 AI 导入课表</h5>
          <p className="note" style={{ marginTop: 4 }}>
            没有日历订阅链接也没关系：直接上传学校课表截图或 PDF（支持 Ctrl+V 粘贴截图），AI 自动读取周一到周五各节课程与时间，预览微调后一键替换校内课表。
          </p>
          <div className="actions" style={{ marginTop: 8 }}>
            <button className="btn-ink solid" onClick={act.openTimetableImport}>
              上传课表截图 / PDF…
            </button>
          </div>
        </div>
      )}
      <ul className="list">
        {data.subscriptions.map((s) => (
          <li key={s.id} style={{ ['--c' as any]: s.kind === 'deadlines' ? CRAYON.ddl : CRAYON.school }}>
            <div>
              {s.name}
              <small>
                {s.kind === 'timetable' ? '固定上课（不可占用）' : s.kind === 'deadlines' ? '作业 / 考试 DDL（里程碑）' : '自动识别课 / DDL'} · {s.eventCount} 个事件 · {s.lastSync ? `同步于 ${new Date(s.lastSync).toLocaleString('zh-CN', { hour12: false })}` : '未同步'}
                {s.lastError ? ` · ⚠️ ${s.lastError}` : ''}
                {/^(https?|webcal)/.test(s.url) ? ` · ${s.url.replace(/(token|key|secret)=[^&]+/gi, '$1=…')}` : ''}
              </small>
            </div>
            <button className="btn-ink red" onClick={() => act.removeSub(s.id)}>
              移除
            </button>
          </li>
        ))}
        {!data.subscriptions.length && <li>还没有课表。</li>}
      </ul>
      <div className="actions" style={{ marginTop: 8 }}>
        {server ? (
          <button
            className="btn-ink"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              const e = await server.syncAll();
              setMsg(e ? `⚠️ ${e}` : '✓ 全部订阅已同步');
              setBusy(false);
            }}
          >
            {busy ? '同步中…' : '⟳ 立即同步全部订阅'}
          </button>
        ) : (
          data.subscriptions.some((s) => s.url.startsWith('demo://')) && (
            <button className="btn-ink" onClick={act.resyncDemo}>
              ⟳ 立即同步演示订阅
            </button>
          )
        )}
        {server && <span className="note" style={{ margin: 0, alignSelf: 'center' }}>服务器每 {server.info.syncIntervalMin} 分钟自动刷新一次</span>}
      </div>
      <div className="frow" style={{ marginTop: 14 }}>
        <label className="field">
          名称
          <input id="sub-name" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          类型
          <select id="sub-kind" value={kind} onChange={(e) => setKind(e.target.value as Subscription['kind'])}>
            <option value="timetable">校内课表 Timetable（不可占用）</option>
            <option value="deadlines">作业 / 考试 DDL Calendar</option>
            <option value="auto">自动识别</option>
          </select>
        </label>
      </div>
      {server ? (
        <>
          <h5 style={{ marginTop: 14 }}>添加订阅链接</h5>
          <p className="note">ManageBac → Calendar → 订阅（Subscribe / iCal）复制链接。课表 Timetable 和作业 / 考试 DDL 各加一条，支持 https:// 和 webcal://。</p>
          <div className="frow">
            <label className="field" style={{ flex: '3 1 260px' }}>
              订阅链接
              <input id="sub-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="webcal://xxx.managebac.cn/student/calendar/…ics" />
            </label>
            <button
              className="btn-ink solid"
              disabled={!url.trim() || busy}
              onClick={async () => {
                setBusy(true);
                const e = await server.addSubscription(name.trim() || 'ManageBac', kind, url.trim());
                setMsg(e ? `⚠️ ${e}` : '✓ 已订阅并完成首次同步');
                if (!e) setUrl('');
                setBusy(false);
              }}
            >
              订阅并同步
            </button>
          </div>
          <h5 style={{ marginTop: 14 }}>或者导入一份 .ics 文件</h5>
        </>
      ) : (
        <>
          <h5 style={{ marginTop: 14 }}>导入 ManageBac 日历</h5>
          <p className="note">
            这个页面运行在 claude.ai 的安全页面里，不能直接访问外部网址：请在 ManageBac 的 Calendar 里下载 .ics 后上传，或把文件内容粘贴进来。本地服务器版可以直接填 https:// / webcal:// 订阅链接并定时刷新。
          </p>
        </>
      )}
      <label className="field" style={{ marginTop: 8 }}>
        粘贴 .ics 内容
        <textarea id="sub-text" value={text} onChange={(e) => setText(e.target.value)} placeholder="BEGIN:VCALENDAR …" />
      </label>
      <div className="actions">
        <button className="btn-ink" disabled={!text.trim()} onClick={() => run(text)}>
          导入粘贴的内容
        </button>
        <button className="btn-ink" onClick={() => file.current?.click()}>
          上传 .ics 文件
        </button>
        <input
          ref={file}
          type="file"
          accept=".ics,text/calendar"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            if (f) await run(await f.text());
            e.target.value = '';
          }}
        />
      </div>
      {msg && <div className="note">{msg}</div>}
    </section>
  );
}

function CoursesTab({ data, act }: { data: AppData; act: SettingsActions }) {
  const [c, setC] = useState({ title: 'SAT 写作课', subject: data.settings.subjects.find((s) => s.name === 'SAT')?.name ?? data.settings.subjects[0]?.name ?? 'SAT', weekday: 5, start: '19:00', end: '21:00', location: '', kind: 'external' as 'school' | 'external' });
  const [newSubj, setNewSubj] = useState('');
  const cur = data.settings.curriculum ?? 'ap';
  const schoolCount = data.courses.filter((x) => x.kind === 'school').length;
  return (
    <section>
      <h5>课程体系与我的科目</h5>
      <div className="actions" style={{ marginTop: 6, marginBottom: 8 }}>
        {act.setCurriculum && (
          <>
            <button className={`btn-ink${cur === 'ap' ? ' solid' : ''}`} onClick={() => act.setCurriculum!('ap')}>
              AP × SAT 科目预设
            </button>
            <button className={`btn-ink${cur === 'ib' ? ' solid' : ''}`} onClick={() => act.setCurriculum!('ib')}>
              IB × SAT 科目预设
            </button>
          </>
        )}
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
        {data.settings.subjects.map((s) => (
          <span key={s.name} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: '1.4px solid var(--k)', padding: '2px 8px', fontSize: 12, background: 'var(--paper)' }}>
            {shortName(s.name)}
            {data.settings.subjects.length > 1 && (
              <button
                type="button"
                aria-label={`移除科目 ${s.name}`}
                onClick={() => act.updateSettings({ ...data.settings, subjects: data.settings.subjects.filter((x) => x.name !== s.name) })}
                style={{ border: 0, background: 'none', padding: '0 2px', fontWeight: 700 }}
              >
                ×
              </button>
            )}
          </span>
        ))}
      </div>
      <div className="frow" style={{ marginBottom: 14 }}>
        <label className="field" style={{ flex: '2 1 200px' }}>
          添加自定义科目（如 AP Euro、Honors Pre-Calc、竞赛）
          <input id="c-newsubj" value={newSubj} onChange={(e) => setNewSubj(e.target.value)} placeholder="输入科目名后点添加" />
        </label>
        <button
          className="btn-ink"
          disabled={!newSubj.trim()}
          onClick={() => {
            const next = ensureSubjectsForNames(data.settings.subjects, [newSubj.trim()], cur);
            act.updateSettings({ ...data.settings, subjects: next });
            setNewSubj('');
          }}
        >
          + 添加科目
        </button>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 10 }}>
        <h5 style={{ margin: 0 }}>每周固定课（校内 {schoolCount} 节 · 校外 {data.courses.length - schoolCount} 节）</h5>
        {act.wipeSchoolClasses && schoolCount > 0 && (
          <button className="btn-ink red" onClick={act.wipeSchoolClasses}>
            清空全部校内课
          </button>
        )}
      </div>
      <ul className="list" style={{ marginTop: 8 }}>
        {data.courses.map((x) => (
          <li key={x.id} style={{ ['--c' as any]: x.kind === 'school' ? CRAYON.school : CRAYON.external }}>
            <div>
              {x.title}
              <small>
                {x.kind === 'school' ? '校内课' : '校外课'} · 每{WEEKDAY_ZH[x.weekday]} {x.start}–{x.end} · {shortName(x.subject)}
                {x.location ? ` · ${x.location}` : ''} · {x.createdVia === 'chat' ? '聊天添加' : x.createdVia === 'demo' ? '演示' : x.createdVia === 'import' ? 'AI 导入' : '设置添加'}
              </small>
            </div>
            <button className="btn-ink red" onClick={() => act.removeCourse(x.id)}>
              删除
            </button>
          </li>
        ))}
        {!data.courses.length && <li>还没有每周固定课。可以点顶部「导入课表」上传截图/PDF，或在下方手动添加。</li>}
      </ul>
      <h5 style={{ marginTop: 14 }}>手动加一门每周固定课</h5>
      <div className="frow">
        <label className="field" style={{ flex: '0 1 95px' }}>
          类型
          <select id="c-kind" value={c.kind} onChange={(e) => setC({ ...c, kind: e.target.value as 'school' | 'external' })}>
            <option value="school">校内课</option>
            <option value="external">校外课</option>
          </select>
        </label>
        <label className="field">
          课程名
          <input id="c-title" value={c.title} onChange={(e) => setC({ ...c, title: e.target.value })} />
        </label>
        <label className="field">
          学科标签
          <select id="c-subj" value={c.subject} onChange={(e) => setC({ ...c, subject: e.target.value })}>
            {data.settings.subjects.map((s) => (
              <option key={s.name} value={s.name}>
                {shortName(s.name)}
              </option>
            ))}
          </select>
        </label>
        <label className="field" style={{ flex: '0 1 90px' }}>
          星期
          <select id="c-wd" value={c.weekday} onChange={(e) => setC({ ...c, weekday: +e.target.value })}>
            {[1, 2, 3, 4, 5, 6, 0].map((w) => (
              <option key={w} value={w}>
                {WEEKDAY_ZH[w]}
              </option>
            ))}
          </select>
        </label>
        <label className="field" style={{ flex: '0 1 100px' }}>
          开始
          <input id="c-start" type="time" value={c.start} onChange={(e) => setC({ ...c, start: e.target.value })} />
        </label>
        <label className="field" style={{ flex: '0 1 100px' }}>
          结束
          <input id="c-end" type="time" value={c.end} onChange={(e) => setC({ ...c, end: e.target.value })} />
        </label>
        <label className="field">
          地点
          <input id="c-loc" value={c.location} onChange={(e) => setC({ ...c, location: e.target.value })} />
        </label>
      </div>
      <div className="actions">
        <button className="btn-ink solid" disabled={!c.title.trim() || c.end <= c.start} onClick={() => act.addCourse({ id: uid('c_'), ...c, createdVia: 'settings' })}>
          加入课表
        </button>
      </div>
      <p className="note">也可以直接在对话里说「每周四晚上 7 点到 9 点 SAT 数学课」或「这周六下午 2 点到 5 点加一节 SAT 模考课」。</p>
    </section>
  );
}

function RoutineTab({ s, act }: { s: AppSettings; act: SettingsActions }) {
  const [f, setF] = useState({ sleepStart: s.sleepStart, wakeTime: s.wakeTime, ls: s.lunch.start, le: s.lunch.end, ds: s.dinner.start, de: s.dinner.end, buf: String(s.bufferMin), gw: rangesToText(s.golden.weekday), ge: rangesToText(s.golden.weekend) });
  const gw = textToRanges(f.gw);
  const ge = textToRanges(f.ge);
  const ok = gw && ge && +f.buf >= 0;
  const T = (k: keyof typeof f, label: string, type = 'time') => (
    <label className="field" style={{ flex: '0 1 110px' }}>
      {label}
      <input id={`r-${k}`} type={type} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
    </label>
  );
  return (
    <section>
      <div className="frow">
        {T('sleepStart', '睡觉')}
        {T('wakeTime', '起床')}
        {T('ls', '午饭开始')}
        {T('le', '午饭结束')}
        {T('ds', '晚饭开始')}
        {T('de', '晚饭结束')}
        {T('buf', '课前课后缓冲（分）', 'number')}
      </div>
      <div className="frow" style={{ marginTop: 8 }}>
        <label className="field">
          工作日黄金专注时段
          <input id="r-gw" value={f.gw} onChange={(e) => setF({ ...f, gw: e.target.value })} placeholder="19:30-22:00" />
        </label>
        <label className="field">
          周末黄金专注时段
          <input id="r-ge" value={f.ge} onChange={(e) => setF({ ...f, ge: e.target.value })} placeholder="09:00-11:30, 14:30-17:30" />
        </label>
      </div>
      {!ok && <div className="warn">时段格式写成 19:30-22:00，多段用逗号隔开。</div>}
      <div className="actions" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
          <input type="checkbox" checked={s.sound} onChange={(e) => act.updateSettings({ ...s, sound: e.target.checked })} />
          开启翻页与打卡印章音效
        </label>
        <button
          className="btn-ink solid"
          disabled={!ok}
          onClick={() =>
            act.updateSettings({ ...s, sleepStart: f.sleepStart, wakeTime: f.wakeTime, lunch: { start: f.ls, end: f.le }, dinner: { start: f.ds, end: f.de }, bufferMin: Math.round(+f.buf), golden: { weekday: gw!, weekend: ge! } })
          }
        >
          保存并重排
        </button>
      </div>
      <p className="note">高认知负荷任务（IA、论文、套题）优先排进黄金时段；单词、整理这类轻量任务去填碎片空档。</p>
    </section>
  );
}

function AiTab({ data, act, aiAvailable }: { data: AppData; act: SettingsActions; aiAvailable: boolean | null }) {
  const S = data.settings;
  const u = data.usage;
  const pct = Math.min(100, (u.calls / Math.max(1, S.ai.monthlyCallCap)) * 100);
  return (
    <section>
      <div className="frow" style={{ alignItems: 'center' }}>
        <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, color: 'var(--ink, var(--k))' }}>
          <input id="ai-claude" type="radio" name="aimode" checked={S.ai.mode === 'claude'} onChange={() => act.updateSettings({ ...S, ai: { ...S.ai, mode: 'claude' } })} />
          Claude 结构化解析（每条消息 1 次调用）
        </label>
        <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, color: 'var(--ink, var(--k))' }}>
          <input id="ai-rules" type="radio" name="aimode" checked={S.ai.mode === 'rules'} onChange={() => act.updateSettings({ ...S, ai: { ...S.ai, mode: 'rules' } })} />
          只用本地规则引擎（零调用）
        </label>
      </div>
      <p className="note">
        {aiAvailable === false ? '⚠️ 这个页面现在拿不到 Claude（未登录或权限被拒），所有消息都走本地中英文规则引擎，功能照常。' : aiAvailable ? '✓ Claude 可用。' : '正在检查 Claude 是否可用…'}
        每条消息只发 1 次精简调用：未来 7 天去重后的课程 / DDL 摘要 + 待办列表，返回意图 JSON；时间块永远由本地确定性排程算法计算，不会让模型编时间戳。
      </p>
      <h5>本月 AI 解析用量（{u.month}）</h5>
      <div className="meter">
        <Wax color={pct > 85 ? CRAYON.P0 : CRAYON.P2} style={{ ['--w' as any]: `${pct}%` }} />
      </div>
      <div className="note">
        {u.calls} / {S.ai.monthlyCallCap} 次 · 约 {(u.tokensIn / 1000).toFixed(1)}k 输入 + {(u.tokensOut / 1000).toFixed(1)}k 输出 token（按字数估算）· 到上限后自动切到本地规则
      </div>
      <div className="frow">
        <label className="field" style={{ flex: '0 1 160px' }}>
          每月调用上限
          <input id="ai-cap" type="number" min={0} value={S.ai.monthlyCallCap} onChange={(e) => act.updateSettings({ ...S, ai: { ...S.ai, monthlyCallCap: Math.max(0, Math.round(+e.target.value || 0)) } })} />
        </label>
      </div>
      <p className="note">本地服务器版默认接 Google Gemini（gemini-4-hydrogen / gemini-3.5-flash-lite 可选，含 $10/月美元额度进度条）；这个 artifact 版用页面自带的 Claude，不需要填 API Key。</p>
    </section>
  );
}

const GEMINI_MODELS = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'];

function ServerAiTab({ data, act, server }: { data: AppData; act: SettingsActions; server: ServerControls }) {
  const i = server.info;
  const S = data.settings;
  const [f, setF] = useState({ provider: i.provider, geminiModel: i.geminiModel, geminiThinking: i.geminiThinking ?? 'low', geminiKey: '', openaiBaseUrl: i.openaiBaseUrl, openaiModel: i.openaiModel, openaiKey: '', budgetUsd: String(i.budgetUsd) });
  const [msg, setMsg] = useState<string | null>(null);
  const effectiveBudget = i.effectiveBudgetUsd ?? i.budgetUsd;
  const pct = Math.min(100, (i.month.costUsd / Math.max(0.01, effectiveBudget)) * 100);
  const hasPersonalKey = !!(i.personalKeySet?.gemini || i.personalKeySet?.openai);
  return (
    <section>
      <h5>本月额度（{new Date().getFullYear()}-{String(new Date().getMonth() + 1).padStart(2, '0')}）</h5>
      <div className="meter">
        <Wax color={pct > 85 ? CRAYON.P0 : CRAYON.P2} style={{ ['--w' as any]: `${pct}%` }} />
      </div>
      <div className="note">
        ${i.month.costUsd.toFixed(4)} / ${effectiveBudget.toFixed(2)} · {i.month.calls} 次调用 · {(i.month.tokensIn / 1000).toFixed(1)}k 输入 + {(i.month.tokensOut / 1000).toFixed(1)}k 输出 token（按设置里的单价估算，以账单为准）· 花完预算后自动切到本地规则
      </div>
      {i.cloud && i.sharedAi?.active && (
        <div className="note">
          ✓ 当前正在使用站点共享的 <strong>{i.sharedAi.model}</strong>（每人每月硬性上限 ${(i.sharedAi.budgetCapUsd ?? effectiveBudget).toFixed(2)}）。如需自定义模型、接口或更高额度，在下方填入你自己的 API Key 即可。
        </div>
      )}
      <div className="frow" style={{ marginTop: 8 }}>
        <label className="field" style={{ flex: '0 1 170px' }}>
          解析方式
          <select id="sv-provider" value={f.provider} onChange={(e) => setF({ ...f, provider: e.target.value as typeof f.provider })}>
            <option value="openai">OpenAI 兼容接口（DeepSeek / 国内直连）</option>
            <option value="gemini">Google Gemini</option>
            <option value="none">只用本地规则</option>
          </select>
        </label>
        <label className="field" style={{ flex: '0 1 130px' }}>
          月预算（美元）
          <input id="sv-budget" type="number" min={0} step={0.5} value={f.budgetUsd} onChange={(e) => setF({ ...f, budgetUsd: e.target.value })} />
        </label>
      </div>
      {f.provider === 'gemini' && (
        <div className="frow" style={{ marginTop: 8 }}>
          <label className="field">
            Gemini 模型
            <select id="sv-gmodel" value={GEMINI_MODELS.includes(f.geminiModel) ? f.geminiModel : '__custom'} onChange={(e) => setF({ ...f, geminiModel: e.target.value === '__custom' ? '' : e.target.value })}>
              <option value="gemini-4-hydrogen">gemini-4-hydrogen（默认）</option>
              <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite（更省额度）</option>
              <option value="__custom">其他模型…</option>
            </select>
          </label>
          {!GEMINI_MODELS.includes(f.geminiModel) && (
            <label className="field">
              模型 ID
              <input id="sv-gmodel-custom" value={f.geminiModel} onChange={(e) => setF({ ...f, geminiModel: e.target.value })} />
            </label>
          )}
          <label className="field" style={{ flex: '0 1 170px' }}>
            思考强度
            <select id="sv-gthink" value={f.geminiThinking} onChange={(e) => setF({ ...f, geminiThinking: e.target.value as typeof f.geminiThinking })}>
              <option value="low">低（推荐，快、省）</option>
              <option value="medium">中</option>
              <option value="high">高（慢、费额度）</option>
              <option value="auto">由模型决定</option>
            </select>
          </label>
          <label className="field" style={{ flex: '2 1 220px' }}>
            Gemini API Key {i.keySet.gemini ? '（已设置，留空不改）' : ''}
            <input id="sv-gkey" type="password" autoComplete="off" value={f.geminiKey} onChange={(e) => setF({ ...f, geminiKey: e.target.value })} placeholder={i.keySet.gemini ? '••••••••' : 'AIza…'} />
          </label>
        </div>
      )}
      {f.provider === 'openai' && (
        <div className="frow" style={{ marginTop: 8 }}>
          <label className="field" style={{ flex: '2 1 220px' }}>
            Base URL
            <input id="sv-obase" value={f.openaiBaseUrl} onChange={(e) => setF({ ...f, openaiBaseUrl: e.target.value })} />
          </label>
          <label className="field">
            模型
            <input id="sv-omodel" value={f.openaiModel} onChange={(e) => setF({ ...f, openaiModel: e.target.value })} />
          </label>
          <label className="field" style={{ flex: '2 1 200px' }}>
            API Key {i.keySet.openai ? '（已设置，留空不改）' : ''}
            <input id="sv-okey" type="password" autoComplete="off" value={f.openaiKey} onChange={(e) => setF({ ...f, openaiKey: e.target.value })} />
          </label>
        </div>
      )}
      <div className="actions">
        <button
          className="btn-ink solid"
          onClick={async () => {
            const patch: Record<string, unknown> = { provider: f.provider, geminiModel: f.geminiModel || 'gemini-4-hydrogen', geminiThinking: f.geminiThinking, openaiBaseUrl: f.openaiBaseUrl, openaiModel: f.openaiModel, budgetUsd: Math.max(0, +f.budgetUsd || 0) };
            if (f.geminiKey.trim()) patch.geminiKey = f.geminiKey.trim();
            if (f.openaiKey.trim()) patch.openaiKey = f.openaiKey.trim();
            await server.save(patch);
            act.updateSettings({ ...S, ai: { ...S.ai, mode: f.provider === 'none' ? 'rules' : 'claude' } });
            setF({ ...f, geminiKey: '', openaiKey: '' });
            setMsg(i.cloud ? '✓ 已保存。Key 只存在你的云端隔离数据库里，不会返回给页面。' : '✓ 已保存。Key 只存在本机的 SQLite 里，不会返回给页面。');
          }}
        >
          保存
        </button>
        {i.cloud && i.sharedAi?.available && (hasPersonalKey || !i.sharedAi.active) && (
          <button
            className="btn-ink"
            onClick={async () => {
              await server.save({ useSharedAi: true });
              act.updateSettings({ ...S, ai: { ...S.ai, mode: 'claude' } });
              setF({ ...f, provider: 'openai', openaiBaseUrl: i.sharedAi!.baseUrl, openaiModel: i.sharedAi!.model, openaiKey: '', geminiKey: '', budgetUsd: String(i.sharedAi!.budgetCapUsd ?? 2) });
              setMsg(`✓ 已恢复使用站点共享 ${i.sharedAi!.model}`);
            }}
          >
            恢复站点共享 {i.sharedAi.model}
          </button>
        )}
      </div>
      {msg && <div className="note">{msg}</div>}
      <p className="note">每条消息只做 1 次结构化 JSON 调用，只带未来 7 天去重后的课程 / DDL 摘要和待办列表；模型只负责理解你说了什么，时间块全部由本地确定性排程算法计算。没填 Key 时用本地中英文规则引擎，功能照常。</p>
    </section>
  );
}

function WechatTab({ s, act, server }: { s: AppSettings; act: SettingsActions; server?: ServerControls }) {
  const wx = server ? server.info.wechat : s.wechat;
  const [wl, setWl] = useState(wx.whitelist.join(', '));
  const [sender, setSender] = useState(wx.whitelist[0] ?? '我的大号');
  const [secret, setSecret] = useState(wx.secret);
  const [text, setText] = useState('物理测验拿了 6/7，今晚再背 20 分钟单词');
  const [res, setRes] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hook = server ? `${location.origin}${server.info.wechat.webhookPath}` : 'POST /api/wechat/webhook';
  const saveWl = async (list: string[]) => {
    if (server) await server.save({ whitelist: list });
    else act.updateSettings({ ...s, wechat: { ...s.wechat, whitelist: list } });
  };
  return (
    <section>
      <p className="note">
        {server ? '微信桥接脚本把小号收到的消息 POST 到下面的地址：' : '真实微信接入走本地服务器版的 webhook：'}
        <span className="mono"> {hook}</span>。Header <span className="mono">x-classflow-secret</span> 校验密钥，只响应白名单里的发送者（你大号的微信号 / 备注名），和对话栏用的是同一套处理逻辑。
        {server ? ' 配套脚本和部署说明见 bridge/ 与 docs/WECHAT.md。' : ''}
      </p>
      <div className="frow">
        <label className="field">
          发送者白名单（逗号分隔）
          <input id="wx-wl" value={wl} onChange={(e) => setWl(e.target.value)} />
        </label>
        <label className="field">
          共享密钥
          <input id="wx-secret-cur" value={wx.secret} readOnly className="mono" />
        </label>
      </div>
      <div className="actions">
        <button className="btn-ink" onClick={() => saveWl(wl.split(/[,，]/).map((x) => x.trim()).filter(Boolean))}>
          保存白名单
        </button>
        <button className="btn-ink" onClick={() => (server ? server.save({ rotateSecret: true }) : act.updateSettings({ ...s, wechat: { ...s.wechat, secret: Math.random().toString(36).slice(2, 14) } }))}>
          重新生成密钥
        </button>
      </div>
      <h5 style={{ marginTop: 14 }}>模拟微信桥接消息联调测试</h5>
      {server && <p className="note">这里会让服务器真的向自己的 webhook 发一次 HTTP 请求，走完整的密钥 + 白名单 + 对话处理流程。</p>}
      <div className="frow">
        <label className="field">
          发送者
          <input id="wx-sender" value={sender} onChange={(e) => setSender(e.target.value)} />
        </label>
        <label className="field">
          x-classflow-secret
          <input id="wx-secret" value={secret} onChange={(e) => setSecret(e.target.value)} className="mono" />
        </label>
      </div>
      <label className="field" style={{ marginTop: 8 }}>
        消息
        <input id="wx-text" value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="actions">
        <button
          className="btn-ink solid"
          disabled={busy || !text.trim()}
          onClick={async () => {
            setBusy(true);
            try {
              const r = await act.simulateWechat(sender, secret, text);
              setRes(`HTTP ${r.status}\n${JSON.stringify(r.body, null, 2)}`);
            } catch (e: any) {
              setRes(`失败：${e?.message ?? e}`);
            }
            setBusy(false);
          }}
        >
          {busy ? '发送中…' : '发送模拟消息'}
        </button>
      </div>
      {res && (
        <pre className="mono" style={{ whiteSpace: 'pre-wrap', background: 'rgba(255,252,244,.7)', padding: 8, marginTop: 8, maxHeight: 200, overflow: 'auto' }}>
          {res}
        </pre>
      )}
    </section>
  );
}

function DataTab({ data, act, persistMode, server }: { data: AppData; act: SettingsActions; persistMode: string; server?: ServerControls }) {
  const [ics, setIcs] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'demo' | 'wipe' | 'wipeTasks' | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const restoreRef = useRef<HTMLInputElement>(null);
  const subUrl = server ? `${location.origin}${server.info.exportPath}` : '';
  const copy = async (t: string, ok: string) => {
    try {
      await navigator.clipboard.writeText(t);
      setMsg(ok);
    } catch {
      setMsg('复制被拦截了，请手动选中复制');
    }
  };
  return (
    <section>
      <h5>{server?.info.calendarSubscribe === false ? '导出到 Apple / Google 日历' : '订阅到 Apple / Google 日历'}</h5>
      {server ? (
        server.info.calendarSubscribe === false ? (
          <>
            <p className="note">导出内容 = AI 排好的任务块（每块提前 15 分钟 VALARM 提醒）+ 校外课（每周 RRULE）+ 临时加课。下载 .ics 文件后双击即可导入手机或电脑日历。</p>
            <div className="actions">
              <a className="btn-ink solid" href={server.info.exportPath} download="classflow.ics" style={{ textDecoration: 'none' }}>
                下载 .ics
              </a>
            </div>
          </>
        ) : (
          <>
            <p className="note">
              导出内容 = AI 排好的任务块（每块提前 15 分钟 VALARM 提醒）+ 校外课（每周 RRULE）+ 临时加课。iPhone：设置 → 日历 → 账户 → 添加已订阅的日历；Mac 日历：文件 → 新建日历订阅；Google Calendar：添加日历 → 通过网址。手机要订阅时，把 localhost 换成电脑的局域网 IP 或你部署的域名。
            </p>
            <label className="field">
              订阅地址（带私密 token，别公开分享）
              <input id="exp-url" readOnly value={subUrl} className="mono" onFocus={(e) => e.target.select()} />
            </label>
            <div className="actions">
              <button className="btn-ink solid" onClick={() => copy(subUrl, '✓ 订阅地址已复制')}>
                复制订阅地址
              </button>
              <a className="btn-ink" href={server.info.exportPath} download="classflow.ics" style={{ textDecoration: 'none' }}>
                下载 .ics
              </a>
              <button className="btn-ink" onClick={() => server.save({ rotateExportToken: true }).then(() => setMsg('✓ 已换新 token，旧订阅地址失效'))}>
                重新生成 token
              </button>
            </div>
          </>
        )
      ) : (
        <>
          <p className="note">
            导出内容 = AI 排好的任务块（每块提前 15 分钟 VALARM 提醒）+ 校外课（每周 RRULE）+ 临时加课。artifact 页面只能存 .txt，保存后把扩展名改成 .ics 双击即可导入；本地服务器版提供可订阅的 <span className="mono">GET /api/calendar/export.ics?token=…</span>，日历会自动刷新。
          </p>
          <div className="actions">
            <button
              className="btn-ink solid"
              onClick={async () => {
                try {
                  setMsg(await act.saveIcs());
                } catch (e: any) {
                  setMsg(`没能保存：${e?.message ?? e}`);
                }
              }}
            >
              保存 classflow-calendar.txt
            </button>
            <button
              className="btn-ink"
              onClick={async () => {
                const t = await act.exportIcs();
                setIcs(t);
                try {
                  await navigator.clipboard.writeText(t);
                  setMsg('✓ .ics 内容已复制');
                } catch {
                  setMsg('复制被拦截了，已在下面展开，可以手动全选复制');
                  setTimeout(() => area.current?.select(), 50);
                }
              }}
            >
              复制 .ics 内容
            </button>
          </div>
        </>
      )}
      {msg && <div className="note">{msg}</div>}
      {ics && (
        <label className="field">
          .ics 预览（{ics.split('BEGIN:VEVENT').length - 1} 个事件）
          <textarea id="ics-out" ref={area} readOnly value={ics} />
        </label>
      )}
      {server?.undo && (server.info.history?.length ?? 0) > 0 && (
        <>
          <h5 style={{ marginTop: 16 }}>操作回溯（最近 {server.info.history!.length} 步）</h5>
          <p className="note">AI 误删课表、误清任务或导入错课表时，点下面任意一条即可直接恢复到该操作之前的状态（对话记录会保留）。</p>
          <ul className="list" style={{ maxHeight: 200, overflow: 'auto' }}>
            {server.info.history!.map((h) => (
              <li key={h.id} style={{ ['--c' as any]: CRAYON.P1 }}>
                <div>
                  {h.label}
                  <small>{new Date(h.ts).toLocaleString('zh-CN', { hour12: false })}</small>
                </div>
                <button
                  className="btn-ink"
                  onClick={async () => {
                    const err = await server.undo!(h.id);
                    setMsg(err ? `⚠️ ${err}` : `✓ 已回溯到「${h.label}」之前`);
                  }}
                >
                  恢复到此步之前
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {(act.backup || act.restore) && (
        <>
          <h5 style={{ marginTop: 16 }}>备份与迁移</h5>
          <p className="note">把整本数据（任务、课表、成绩、耗时记录、对话、涂鸦）存成一个 .json 文件，可以在 Mac 本地版、Windows 桌面版和 claude.ai 页面版之间互相导入。</p>
          <div className="actions">
            {act.backup && (
              <button className="btn-ink solid" onClick={async () => setMsg(await act.backup!())}>
                导出备份
              </button>
            )}
            {act.restore && (
              <>
                <button className="btn-ink" onClick={() => restoreRef.current?.click()}>
                  导入备份…
                </button>
                <input
                  ref={restoreRef}
                  type="file"
                  accept=".json,application/json"
                  hidden
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) setMsg(await act.restore!(await f.text()));
                  }}
                />
              </>
            )}
          </div>
          <p className="note">导入会替换当前这本的全部数据。</p>
        </>
      )}
      <h5 style={{ marginTop: 16 }}>数据</h5>
      <p className="note">
        {persistMode === 'server'
          ? server?.info.cloud
            ? '你的数据保存在云端独立的个人 SQLite 空间里（与其他同学完全隔离），服务器每日自动备份，也建议偶尔点上方「导出备份」存一份。'
            : server?.info.desktop
              ? '数据保存在这台电脑上的单文件 SQLite 里（%APPDATA%\\ClassFlow\\classflow.db）。'
              : '数据保存在本机的单文件 SQLite（data/classflow.db）里。'
          : persistMode === 'db'
            ? '你的数据保存在这个 artifact 的私有空间里（只有你自己能看到），换设备登录同一账号也在。'
            : persistMode === 'local'
              ? '你的数据保存在这个浏览器里。'
              : '当前环境无法保存，刷新后会回到演示数据。'}
        {data.demo ? ' 现在是演示数据。' : ''}
        {` 当前：${data.tasks.length} 个任务 · ${data.courses.length} 门周课 · ${data.events.length} 条日程事件 · ${data.grades.length} 条成绩。`}
      </p>
      <div className="actions">
        {confirm === null && (
          <>
            {act.wipeTasks && (
              <button className="btn-ink red" onClick={() => setConfirm('wipeTasks')}>
                清空全部任务
              </button>
            )}
            <button className="btn-ink red" onClick={() => setConfirm('wipe')}>
              彻底清空成空白
            </button>
            <button className="btn-ink" onClick={() => setConfirm('demo')}>
              重置为演示数据
            </button>
          </>
        )}
        {confirm && (
          <>
            <span className="warn" style={{ marginTop: 0, alignSelf: 'center' }}>
              {confirm === 'demo'
                ? '会用演示数据替换当前所有任务、成绩和课表，确定？'
                : confirm === 'wipeTasks'
                  ? '会清空全部待办和已完成任务（保留课表和成绩），确定？'
                  : '会删除所有任务、成绩、课表、DDL、对话和涂鸦，确定？'}
            </span>
            <button
              className="btn-ink red"
              onClick={() => {
                if (confirm === 'demo') act.resetDemo();
                else if (confirm === 'wipeTasks') act.wipeTasks?.();
                else act.wipe();
                setConfirm(null);
              }}
            >
              确定
            </button>
            <button className="btn-ink" onClick={() => setConfirm(null)}>
              算了
            </button>
          </>
        )}
      </div>
    </section>
  );
}

function AccountTab({ auth }: { auth: AuthControls }) {
  const [oldPw, setOldPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [newPw2, setNewPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const submit = async () => {
    if (newPw.length < 6) return setMsg('⚠️ 新密码至少需要 6 位');
    if (newPw !== newPw2) return setMsg('⚠️ 两次输入的新密码不一致');
    setBusy(true);
    setMsg(null);
    const err = await auth.changePassword(oldPw, newPw);
    setBusy(false);
    if (err) {
      setMsg(`⚠️ ${err}`);
    } else {
      setOldPw('');
      setNewPw('');
      setNewPw2('');
      setMsg('✓ 密码已更新，其他设备上的旧登录态已自动失效');
    }
  };

  return (
    <section>
      <h5>当前账号</h5>
      <div className="note" style={{ marginTop: 0 }}>
        已登录为 <strong>{auth.username}</strong> · 你的课表、任务、成绩和 AI 额度都保存在独立空间里，不会与其他同学混淆。
      </div>
      <h5 style={{ marginTop: 14 }}>修改密码</h5>
      <div className="frow">
        <label className="field">
          原密码
          <input id="acc-oldpw" type="password" autoComplete="current-password" value={oldPw} onChange={(e) => setOldPw(e.target.value)} />
        </label>
        <label className="field">
          新密码（至少 6 位）
          <input id="acc-newpw" type="password" autoComplete="new-password" value={newPw} onChange={(e) => setNewPw(e.target.value)} />
        </label>
        <label className="field">
          确认新密码
          <input id="acc-newpw2" type="password" autoComplete="new-password" value={newPw2} onChange={(e) => setNewPw2(e.target.value)} />
        </label>
      </div>
      <div className="actions">
        <button className="btn-ink solid" disabled={busy || !oldPw || !newPw} onClick={() => void submit()}>
          {busy ? '保存中…' : '更新密码'}
        </button>
        <button className="btn-ink red" onClick={() => void auth.logout()}>
          退出登录
        </button>
      </div>
      {msg && <div className="note">{msg}</div>}
    </section>
  );
}
