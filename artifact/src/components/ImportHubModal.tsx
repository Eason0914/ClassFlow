import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Subscription } from '../model.ts';
import type { ImportedCourseItem, ImportedGradeItem, ImportedTaskItem } from '../ops.ts';
import { fmtDate, WEEKDAY_ZH } from '../../../server/time.ts';
import { fileToSharpDataUrl, pdfToHybridPages, type UploadPreview } from '../lib/mediaUpload.ts';
import { activeOverlapIndices, applyElectiveChoice, buildConflictGroups } from '../lib/timetableConflicts.ts';
import { Card } from './Modals.tsx';

export type ImportTab = 'mb' | 'timetable';

export function ImportHubModal(props: {
  initialTab?: ImportTab;
  subjects: string[];
  parseTimetable: (input: { images?: string[]; text?: string; selectedCourses?: string }) => Promise<{ courses: ImportedCourseItem[]; notes: string[]; model: string }>;
  parseManageBacBundle: (input: { images?: string[]; text?: string; defaultSubject?: string }) => Promise<{ grades: ImportedGradeItem[]; tasks: ImportedTaskItem[]; notes: string[]; model: string }>;
  onImportTimetable: (replaceSchool: boolean, courses: ImportedCourseItem[]) => Promise<string | null>;
  onImportBundle: (opts: { replaceGrades: boolean; dedupe: boolean; grades: ImportedGradeItem[]; tasks: ImportedTaskItem[] }) => Promise<string | null>;
  onAddSubscription?: (name: string, kind: Subscription['kind'], url: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<ImportTab>(props.initialTab ?? 'mb');
  return (
    <Card title="⚡ 一键导入中心" onClose={props.onClose} wide>
      <div className="ctabs" role="tablist" style={{ marginTop: 4, marginBottom: 12 }}>
        <button type="button" role="tab" aria-selected={tab === 'mb'} className={`ctab${tab === 'mb' ? ' on' : ''}`} onClick={() => setTab('mb')}>
          📋 ManageBac 成绩 + 作业（一次全导）
        </button>
        <button type="button" role="tab" aria-selected={tab === 'timetable'} className={`ctab${tab === 'timetable' ? ' on' : ''}`} onClick={() => setTab('timetable')}>
          🗓 学校课表（支持走班选课）
        </button>
      </div>
      {tab === 'mb' ? (
        <ManageBacBundlePane
          subjects={props.subjects}
          parseManageBacBundle={props.parseManageBacBundle}
          onImportBundle={props.onImportBundle}
          onAddSubscription={props.onAddSubscription}
          onClose={props.onClose}
        />
      ) : (
        <TimetablePane
          subjects={props.subjects}
          parseTimetable={props.parseTimetable}
          onImportTimetable={props.onImportTimetable}
          onClose={props.onClose}
        />
      )}
    </Card>
  );
}

// ============================================================================ Tab 1: ManageBac Bundle (Tasks + Exams + Grades)
const MAX_MB_IMAGES = 16;
const MAX_PDF_TEXT_PAGES = 50;

function ManageBacBundlePane(props: {
  subjects: string[];
  parseManageBacBundle: (input: { images?: string[]; text?: string; defaultSubject?: string }) => Promise<{ grades: ImportedGradeItem[]; tasks: ImportedTaskItem[]; notes: string[]; model: string }>;
  onImportBundle: (opts: { replaceGrades: boolean; dedupe: boolean; grades: ImportedGradeItem[]; tasks: ImportedTaskItem[] }) => Promise<string | null>;
  onAddSubscription?: (name: string, kind: Subscription['kind'], url: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const [previews, setPreviews] = useState<UploadPreview[]>([]);
  const [extraPdfText, setExtraPdfText] = useState('');
  const [rawText, setRawText] = useState('');
  const [defaultSubject, setDefaultSubject] = useState('');
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [tasks, setTasks] = useState<(ImportedTaskItem & { checked: boolean })[] | null>(null);
  const [grades, setGrades] = useState<(ImportedGradeItem & { checked: boolean })[] | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [modelUsed, setModelUsed] = useState('');
  const [dedupe, setDedupe] = useState(true);
  const [replaceGrades, setReplaceGrades] = useState(false);

  // Quick .ics subscription link
  const [icsUrl, setIcsUrl] = useState('');
  const [icsBusy, setIcsBusy] = useState(false);
  const [icsMsg, setIcsMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const addFiles = async (files: FileList | File[]) => {
    setError(null);
    const arr = Array.from(files);
    if (!arr.length) return;
    const nextImgs: UploadPreview[] = [];
    const nextExtra: string[] = [];
    const appended: string[] = [];
    try {
      for (const f of arr) {
        const lower = f.name.toLowerCase();
        if (f.type === 'application/pdf' || lower.endsWith('.pdf')) {
          const remain = Math.max(0, MAX_MB_IMAGES - previews.length - nextImgs.length);
          setStatus(`正在提取 PDF「${f.name}」的文字与页面…`);
          const { pages, extraText } = await pdfToHybridPages(f, remain, MAX_PDF_TEXT_PAGES);
          nextImgs.push(...pages);
          if (extraText) nextExtra.push(extraText);
        } else if (f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(lower)) {
          if (previews.length + nextImgs.length >= MAX_MB_IMAGES) continue;
          setStatus(`正在处理截图「${f.name}」…`);
          const dataUrl = await fileToSharpDataUrl(f);
          nextImgs.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name: f.name || '截图', dataUrl });
        } else if (/\.(csv|tsv|txt)$/i.test(lower) || f.type.startsWith('text/')) {
          const txt = await f.text();
          if (txt.trim()) appended.push(`[${f.name}]\n${txt.trim()}`);
        } else {
          setError(`不支持的文件格式：${f.name}（请上传 PDF、截图或 CSV/TXT）`);
        }
      }
      if (nextImgs.length) setPreviews((cur) => [...cur, ...nextImgs].slice(0, MAX_MB_IMAGES));
      if (nextExtra.length) setExtraPdfText((cur) => [cur, ...nextExtra].filter(Boolean).join('\n---\n'));
      if (appended.length) setRawText((cur) => [cur.trim(), ...appended].filter(Boolean).join('\n\n'));
    } catch (e: any) {
      setError(e?.message ?? '读取文件失败');
    } finally {
      setStatus(null);
    }
  };

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inEditable = !!target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable);
      const plain = e.clipboardData?.getData('text/plain') ?? '';
      // Never hijack webpage Ctrl+A / Ctrl+C text pastes as images (pages often include icons/avatars in clipboard items)
      if (plain.trim()) {
        if (!inEditable) {
          e.preventDefault();
          setRawText((cur) => (cur.trim() ? `${cur.trim()}\n\n${plain}` : plain));
        }
        return;
      }
      const items = e.clipboardData?.items;
      if (!items) return;
      const imgs: File[] = [];
      for (const it of items) {
        if (it.kind === 'file' && it.type.startsWith('image/')) {
          const f = it.getAsFile();
          if (f) imgs.push(f);
        }
      }
      if (imgs.length) {
        e.preventDefault();
        void addFiles(imgs);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [previews.length]);

  const runParse = async () => {
    const pdfTexts = previews.map((p) => p.extractedText).filter(Boolean).join('\n---\n');
    const combinedText = [rawText.trim(), pdfTexts, extraPdfText.trim()].filter(Boolean).join('\n\n');
    if (!previews.length && !combinedText) return;
    setParsing(true);
    setError(null);
    setStatus('AI 正在同时提取未完成作业/考试 DDL 和已出分历史成绩…');
    try {
      const r = await props.parseManageBacBundle({
        images: previews.map((p) => p.dataUrl),
        text: combinedText || undefined,
        defaultSubject: defaultSubject || undefined,
      });
      setTasks(r.tasks.map((t) => ({ ...t, checked: true })));
      setGrades(r.grades.map((g) => ({ ...g, checked: true })));
      setNotes(r.notes ?? []);
      setModelUsed(r.model);
      setStatus(`✓ 一次识别出 ${r.tasks.length} 条作业/考试 + ${r.grades.length} 条历史成绩（${r.model}）`);
    } catch (e: any) {
      setError(e?.message ?? '识别失败');
      setStatus(null);
    } finally {
      setParsing(false);
    }
  };

  const checkedTasks = (tasks ?? []).filter((t) => t.checked);
  const checkedGrades = (grades ?? []).filter((g) => g.checked);

  const confirmImport = async () => {
    if (!checkedTasks.length && !checkedGrades.length) return;
    setSaving(true);
    setError(null);
    const err = await props.onImportBundle({
      replaceGrades,
      dedupe,
      tasks: checkedTasks.map(({ checked: _c, ...rest }) => rest),
      grades: checkedGrades.map(({ checked: _c, ...rest }) => rest),
    });
    setSaving(false);
    if (err) setError(err);
    else props.onClose();
  };

  return (
    <div>
      <div className="note" style={{ marginTop: 0, padding: '8px 10px', border: '1.5px solid var(--k)', background: 'rgba(255, 232, 0, 0.22)' }}>
        <strong>不用交 ManageBac 密码，一次把「成绩 + 作业/考试」全导进来：</strong>
        <br />
        1. <strong>最省事（推荐）</strong>：打开 ManageBac 的 <code>Tasks &amp; Units</code> / <code>Upcoming</code> / <code>Gradebook</code>，按 <strong>Ctrl+A / Cmd+A → Ctrl+C</strong> 全选复制，直接粘到下面（已出分的进成绩单，未提交/即将截止的自动进待办并排程）；
        <br />
        2. <strong>或传文件</strong>：直接上传 ManageBac 成绩单 <strong>PDF</strong>（不限字数，自动读多页文字）、<strong>截图</strong>（支持 Ctrl+V 粘贴）或 <strong>CSV</strong>。
      </div>

      <div className="frow" style={{ marginTop: 10, alignItems: 'center' }}>
        <div className="actions" style={{ marginTop: 0 }}>
          <button className="btn-ink solid" type="button" disabled={parsing} onClick={() => fileRef.current?.click()}>
            上传 PDF / 截图 / CSV
          </button>
          {(previews.length > 0 || extraPdfText) && (
            <button
              className="btn-ink"
              type="button"
              disabled={parsing}
              onClick={() => {
                setPreviews([]);
                setExtraPdfText('');
                setTasks(null);
                setGrades(null);
                setStatus(null);
              }}
            >
              清空文件
            </button>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,application/pdf,.pdf,.csv,.tsv,.txt,text/csv,text/plain"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files?.length) void addFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
        <label className="field" style={{ flex: '1 1 200px', maxWidth: 280 }}>
          默认科目（粘贴单科页时选一下更稳）
          <select value={defaultSubject} onChange={(e) => setDefaultSubject(e.target.value)}>
            <option value="">自动识别（多科汇总 / Upcoming / Reports）</option>
            {props.subjects.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
      </div>

      {previews.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
          {previews.map((p) => (
            <div key={p.id} style={{ border: '1.5px solid var(--k)', padding: 4, background: 'var(--paper)', width: 120, position: 'relative' }}>
              <img src={p.dataUrl} alt={p.name} style={{ width: '100%', height: 76, objectFit: 'cover', display: 'block' }} />
              <div className="mono" style={{ fontSize: 10, marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={p.name}>
                {p.name}
              </div>
              <button
                type="button"
                aria-label={`移除 ${p.name}`}
                onClick={() => setPreviews((cur) => cur.filter((x) => x.id !== p.id))}
                style={{ position: 'absolute', top: 2, right: 2, background: 'var(--k)', color: 'var(--paper)', border: 0, width: 18, height: 18, lineHeight: '16px', fontSize: 11 }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      <label className="field" style={{ marginTop: 10 }}>
        直接粘贴 ManageBac 页面全文（不限字数，超长内容自动分段提取，不用删菜单杂字）
        <textarea
          rows={4}
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
          placeholder="在 ManageBac 作业/成绩页按 Ctrl+A / Cmd+A → Ctrl+C 粘到这里。AI 会自动把「未交作业 / 即将考试」排进日程，把「已出分数（94%、46/50、6/7、A- 等）」收进学情版。"
        />
        {rawText.trim().length > 0 && (
          <span style={{ fontSize: 11, color: 'var(--k-soft)' }}>
            已粘贴 {rawText.trim().length.toLocaleString()} 字（无字数限制{rawText.trim().length > 65000 ? '，将自动分段识别' : ''}）
          </span>
        )}
      </label>

      <div className="actions" style={{ marginTop: 10 }}>
        <button className="btn-ink solid" type="button" disabled={parsing || (!previews.length && !rawText.trim() && !extraPdfText.trim())} onClick={() => void runParse()}>
          {parsing ? 'AI 正在提取成绩与作业…' : tasks || grades ? '重新识别' : '开始 AI 一键识别（成绩 + 作业）'}
        </button>
      </div>

      {status && <div className="note">{status}</div>}
      {error && <div className="warn">⚠️ {error}</div>}
      {notes.length > 0 && <div className="note">AI 备注：{notes.join('；')}</div>}

      {(tasks || grades) && (
        <section style={{ marginTop: 12 }}>
          <datalist id="cf-mb-subjects">
            {props.subjects.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>

          {tasks && (
            <div style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <h5 style={{ margin: 0 }}>
                  📝 待办作业 &amp; 考试 DDL（已勾选 {checkedTasks.length} / {tasks.length}）
                </h5>
                <button
                  className="btn-ink"
                  type="button"
                  style={{ padding: '2px 8px', fontSize: 11 }}
                  onClick={() =>
                    setTasks((cur) => [
                      ...(cur ?? []),
                      { title: '作业', subject: defaultSubject || props.subjects[0] || 'AP Calculus BC', deadline: fmtDate(new Date()), estimateMin: 45, kind: 'assignment', checked: true },
                    ])
                  }
                >
                  + 加一条任务
                </button>
              </div>
              {tasks.length === 0 ? (
                <div className="note">本次内容里没有检测到未完成的作业或考试。</div>
              ) : (
                <div style={{ maxHeight: 200, overflow: 'auto', border: '1.5px solid var(--k)', padding: 6, background: 'rgba(255,252,244,.65)' }}>
                  {tasks.map((t, i) => (
                    <div key={i} className="frow" style={{ marginBottom: 5, alignItems: 'center', gap: 6, opacity: t.checked ? 1 : 0.45 }}>
                      <input type="checkbox" checked={t.checked} onChange={(e) => setTasks((cur) => cur!.map((x, j) => (j === i ? { ...x, checked: e.target.checked } : x)))} />
                      <select
                        aria-label="类型"
                        value={t.kind}
                        onChange={(e) => setTasks((cur) => cur!.map((x, j) => (j === i ? { ...x, kind: e.target.value as 'assignment' | 'exam' } : x)))}
                        style={{ width: 78, flex: '0 0 auto' }}
                      >
                        <option value="assignment">作业待办</option>
                        <option value="exam">考试 DDL</option>
                      </select>
                      <input
                        aria-label="截止日期"
                        value={t.deadline}
                        onChange={(e) => setTasks((cur) => cur!.map((x, j) => (j === i ? { ...x, deadline: e.target.value } : x)))}
                        placeholder="YYYY-MM-DD"
                        style={{ width: 130, flex: '0 0 auto' }}
                      />
                      <input
                        aria-label="科目"
                        list="cf-mb-subjects"
                        value={t.subject}
                        onChange={(e) => setTasks((cur) => cur!.map((x, j) => (j === i ? { ...x, subject: e.target.value } : x)))}
                        placeholder="科目"
                        style={{ flex: '1 1 115px' }}
                      />
                      <input
                        aria-label="任务名"
                        value={t.title}
                        onChange={(e) => setTasks((cur) => cur!.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))}
                        placeholder="任务名"
                        style={{ flex: '2 1 150px' }}
                      />
                      <input
                        aria-label="预计分钟"
                        type="number"
                        value={t.estimateMin}
                        onChange={(e) => {
                          const v = parseInt(e.target.value, 10);
                          if (isFinite(v) && v > 0) setTasks((cur) => cur!.map((x, j) => (j === i ? { ...x, estimateMin: v } : x)));
                        }}
                        style={{ width: 54, flex: '0 0 auto' }}
                        title="预计耗时（分钟）"
                      />
                      <span className="mono" style={{ fontSize: 10 }}>
                        分
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {grades && (
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <h5 style={{ margin: 0 }}>
                  📊 历史已出分成绩（已勾选 {checkedGrades.length} / {grades.length} · {modelUsed}）
                </h5>
                <button
                  className="btn-ink"
                  type="button"
                  style={{ padding: '2px 8px', fontSize: 11 }}
                  onClick={() =>
                    setGrades((cur) => [
                      ...(cur ?? []),
                      { date: fmtDate(new Date()), subject: defaultSubject || props.subjects[0] || 'AP Calculus BC', score: 90, max: 100, note: '测验', checked: true },
                    ])
                  }
                >
                  + 加一条成绩
                </button>
              </div>
              {grades.length === 0 ? (
                <div className="note">本次内容里没有检测到已出分的成绩。</div>
              ) : (
                <div style={{ maxHeight: 200, overflow: 'auto', border: '1.5px solid var(--k)', padding: 6, background: 'rgba(255,252,244,.65)' }}>
                  {grades.map((g, i) => (
                    <div key={i} className="frow" style={{ marginBottom: 5, alignItems: 'center', gap: 6, opacity: g.checked ? 1 : 0.45 }}>
                      <input type="checkbox" checked={g.checked} onChange={(e) => setGrades((cur) => cur!.map((x, j) => (j === i ? { ...x, checked: e.target.checked } : x)))} />
                      <input
                        aria-label="日期"
                        type="date"
                        value={g.date}
                        onChange={(e) => setGrades((cur) => cur!.map((x, j) => (j === i ? { ...x, date: e.target.value } : x)))}
                        style={{ width: 130, flex: '0 0 auto' }}
                      />
                      <input
                        aria-label="科目"
                        list="cf-mb-subjects"
                        value={g.subject}
                        onChange={(e) => setGrades((cur) => cur!.map((x, j) => (j === i ? { ...x, subject: e.target.value } : x)))}
                        placeholder="科目"
                        style={{ flex: '1.3 1 120px' }}
                      />
                      <input
                        aria-label="分数"
                        type="number"
                        step="any"
                        value={g.score}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value);
                          if (isFinite(v)) setGrades((cur) => cur!.map((x, j) => (j === i ? { ...x, score: v } : x)));
                        }}
                        style={{ width: 62, flex: '0 0 auto' }}
                      />
                      <span>/</span>
                      <input
                        aria-label="满分"
                        type="number"
                        step="any"
                        value={g.max}
                        onChange={(e) => {
                          const v = parseFloat(e.target.value);
                          if (isFinite(v) && v > 0) setGrades((cur) => cur!.map((x, j) => (j === i ? { ...x, max: v } : x)));
                        }}
                        style={{ width: 58, flex: '0 0 auto' }}
                      />
                      <input
                        aria-label="备注"
                        value={g.note}
                        onChange={(e) => setGrades((cur) => cur!.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))}
                        placeholder="测验/作业名"
                        style={{ flex: '1.8 1 130px' }}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="actions" style={{ marginTop: 12, alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input type="checkbox" checked={dedupe} onChange={(e) => setDedupe(e.target.checked)} />
                自动跳过已有重复项（每周重复粘一遍不会重复）
              </label>
              {checkedGrades.length > 0 && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input type="checkbox" checked={replaceGrades} onChange={(e) => setReplaceGrades(e.target.checked)} />
                  清空旧成绩后全新导入成绩（作业不受影响）
                </label>
              )}
            </div>
            <button
              className="btn-ink solid"
              type="button"
              disabled={saving || (!checkedTasks.length && !checkedGrades.length)}
              onClick={() => void confirmImport()}
            >
              {saving
                ? '导入中…'
                : `✓ 确认一键导入${checkedTasks.length ? ` ${checkedTasks.length} 条作业` : ''}${checkedTasks.length && checkedGrades.length ? ' +' : ''}${checkedGrades.length ? ` ${checkedGrades.length} 条成绩` : ''}`}
            </button>
          </div>
        </section>
      )}

      {props.onAddSubscription && (
        <details style={{ marginTop: 14, borderTop: '1px dashed var(--k-faint)', paddingTop: 10 }}>
          <summary style={{ cursor: 'pointer', fontSize: 12, fontWeight: 700 }}>
            🔗 进阶：绑定 ManageBac 日历 .ics 链接（以后自动定时同步作业 DDL，仅同步日程/DDL 不含成绩）
          </summary>
          <div className="frow" style={{ marginTop: 8, alignItems: 'center' }}>
            <input
              className="inline-in"
              style={{ flex: '1 1 260px' }}
              value={icsUrl}
              onChange={(e) => setIcsUrl(e.target.value)}
              placeholder="ManageBac → Calendar → Subscribe → 复制 webcal:// 或 https://...ics 链接"
            />
            <button
              className="btn-ink solid"
              type="button"
              disabled={icsBusy || !icsUrl.trim()}
              onClick={async () => {
                setIcsBusy(true);
                setIcsMsg(null);
                const err = await props.onAddSubscription!('ManageBac · DDL', 'deadlines', icsUrl.trim());
                setIcsBusy(false);
                if (err) setIcsMsg(`⚠️ ${err}`);
                else {
                  setIcsMsg('✓ 已绑定并拉取 ManageBac 日历 DDL！');
                  setIcsUrl('');
                }
              }}
            >
              {icsBusy ? '同步中…' : '绑定同步'}
            </button>
          </div>
          {icsMsg && <div className="note">{icsMsg}</div>}
        </details>
      )}
    </div>
  );
}

// ============================================================================ Tab 2: Timetable (Master Grade + Elective Picker)
const MAX_TT_IMAGES = 10;

function TimetablePane(props: {
  subjects: string[];
  parseTimetable: (input: { images?: string[]; text?: string; selectedCourses?: string }) => Promise<{ courses: ImportedCourseItem[]; notes: string[]; model: string }>;
  onImportTimetable: (replaceSchool: boolean, courses: ImportedCourseItem[]) => Promise<string | null>;
  onClose: () => void;
}) {
  const [previews, setPreviews] = useState<UploadPreview[]>([]);
  const [selectedCourses, setSelectedCourses] = useState('');
  const [rawText, setRawText] = useState('');
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<ImportedCourseItem[] | null>(null);
  const [selectedFlags, setSelectedFlags] = useState<boolean[]>([]);
  const [dayFilter, setDayFilter] = useState<number | 'all' | 'selected'>('all');
  const [notes, setNotes] = useState<string[]>([]);
  const [modelUsed, setModelUsed] = useState('');
  const [replaceSchool, setReplaceSchool] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);

  const addFiles = async (files: FileList | File[]) => {
    setError(null);
    const arr = Array.from(files);
    if (!arr.length) return;
    const next: UploadPreview[] = [];
    try {
      for (const f of arr) {
        if (previews.length + next.length >= MAX_TT_IMAGES) break;
        if (f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')) {
          setStatus(`正在高清渲染并提取 PDF「${f.name}」…`);
          const { pages } = await pdfToHybridPages(f, MAX_TT_IMAGES - previews.length - next.length);
          next.push(...pages);
        } else if (f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(f.name)) {
          setStatus(`正在处理课表截图「${f.name}」…`);
          const dataUrl = await fileToSharpDataUrl(f);
          next.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name: f.name || '课表截图', dataUrl });
        } else {
          setError(`不支持的文件格式：${f.name}（请上传 PNG/JPG/WebP 截图或 PDF）`);
        }
      }
      if (next.length) setPreviews((cur) => [...cur, ...next].slice(0, MAX_TT_IMAGES));
    } catch (e: any) {
      setError(e?.message ?? '读取文件失败');
    } finally {
      setStatus(null);
    }
  };

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inEditable = !!target && (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT' || target.isContentEditable);
      const plain = e.clipboardData?.getData('text/plain') ?? '';
      // Never hijack webpage Ctrl+A / Ctrl+C text pastes as images (pages often include icons/avatars in clipboard items)
      if (plain.trim()) {
        if (!inEditable) {
          e.preventDefault();
          setRawText((cur) => (cur.trim() ? `${cur.trim()}\n\n${plain}` : plain));
        }
        return;
      }
      const items = e.clipboardData?.items;
      if (!items) return;
      const imgs: File[] = [];
      for (const it of items) {
        if (it.kind === 'file' && it.type.startsWith('image/')) {
          const f = it.getAsFile();
          if (f) imgs.push(f);
        }
      }
      if (imgs.length) {
        e.preventDefault();
        void addFiles(imgs);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [previews.length]);

  const runParse = async () => {
    if (!previews.length && !rawText.trim()) return;
    setParsing(true);
    setError(null);
    setStatus('AI 正在识别横向/纵向课表与节次时间（自动兼容走班分班总表，约需 8–25 秒）…');
    try {
      const pdfTexts = previews.map((p) => p.extractedText).filter(Boolean).join('\n---\n');
      const combinedText = [rawText.trim(), pdfTexts].filter(Boolean).join('\n\n');
      const r = await props.parseTimetable({
        images: previews.map((p) => p.dataUrl),
        text: combinedText || undefined,
        selectedCourses: selectedCourses.trim() || undefined,
      });
      setRows(r.courses);
      setSelectedFlags(r.courses.map(() => true));
      setDayFilter('all');
      setNotes(r.notes ?? []);
      setModelUsed(r.model);
      setStatus(`✓ 已识别出 ${r.courses.length} 条课程记录（${r.model}），如有走班多选课可在下方一键勾选`);
    } catch (e: any) {
      setError(e?.message ?? '课表识别失败');
      setStatus(null);
    } finally {
      setParsing(false);
    }
  };

  const conflictGroups = useMemo(() => (rows ? buildConflictGroups(rows) : []), [rows]);
  const overlapIndices = useMemo(() => (rows ? activeOverlapIndices(rows, selectedFlags) : new Set<number>()), [rows, selectedFlags]);
  const selectedCount = useMemo(() => selectedFlags.filter(Boolean).length, [selectedFlags]);

  const dayCounts = useMemo(() => {
    const m = new Map<number, number>();
    (rows ?? []).forEach((r, i) => {
      if (selectedFlags[i]) m.set(r.weekday, (m.get(r.weekday) ?? 0) + 1);
    });
    return m;
  }, [rows, selectedFlags]);

  const updateRow = (idx: number, patch: Partial<ImportedCourseItem>) => {
    setRows((cur) => (cur ? cur.map((r, i) => (i === idx ? { ...r, ...patch } : r)) : cur));
  };

  const confirmImport = async () => {
    if (!rows?.length) return;
    const picked = rows.filter((_, i) => selectedFlags[i]);
    if (!picked.length) {
      setError('至少勾选 1 节课再导入');
      return;
    }
    setSaving(true);
    setError(null);
    const err = await props.onImportTimetable(replaceSchool, picked);
    setSaving(false);
    if (err) setError(err);
    else props.onClose();
  };

  return (
    <div>
      <p className="note" style={{ marginTop: 0 }}>
        支持<strong>横向（周一~五在左侧、Period 1~10 在上方）</strong>和<strong>纵向</strong>课表截图 / PDF，也支持直接 <strong>Ctrl+V / Cmd+V</strong> 粘贴截图。
      </p>

      <label
        className="field"
        style={{
          padding: '8px 10px',
          border: '1.6px solid var(--k)',
          background: 'rgba(255, 232, 0, 0.22)',
          color: 'var(--k)',
        }}
      >
        <strong style={{ fontSize: 12 }}>🎯 如果上传的是「全年级走班 / 分班总课表」（一格里塞了多门选修课），把你选的课/班号写在这（推荐）：</strong>
        <input
          value={selectedCourses}
          onChange={(e) => setSelectedCourses(e.target.value)}
          placeholder="例如：AP PhyC-M C2, AP Chem C2, AP Cal BC C2, preAP ENG1, AP WH, AP CSA, Boys PE, AP Seminar, PBL AI"
          style={{ marginTop: 4 }}
        />
        <span style={{ fontSize: 11, color: 'var(--k-soft)', fontFamily: 'var(--f-body)' }}>
          填了后 AI 会自动只保留你的选课和全年级公共课；没填也没关系，识别完下方会出现「走班一键选课器」让你点选。
        </span>
      </label>

      <div className="actions" style={{ marginTop: 10 }}>
        <button className="btn-ink solid" type="button" disabled={parsing || previews.length >= MAX_TT_IMAGES} onClick={() => fileRef.current?.click()}>
          选择课表截图 / PDF
        </button>
        {previews.length > 0 && (
          <button
            className="btn-ink"
            type="button"
            disabled={parsing}
            onClick={() => {
              setPreviews([]);
              setRows(null);
              setSelectedFlags([]);
              setStatus(null);
            }}
          >
            清空文件
          </button>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,application/pdf,.pdf"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) void addFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      {previews.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 8 }}>
          {previews.map((p) => (
            <div key={p.id} style={{ border: '1.6px solid var(--k)', padding: 4, background: 'var(--paper)', width: 136, position: 'relative' }}>
              <img src={p.dataUrl} alt={p.name} style={{ width: '100%', height: 84, objectFit: 'cover', display: 'block' }} />
              <div className="mono" style={{ fontSize: 10, marginTop: 3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={p.name}>
                {p.name}
                {p.extractedText ? ' · 含文字' : ''}
              </div>
              <button
                type="button"
                aria-label={`移除 ${p.name}`}
                onClick={() => setPreviews((cur) => cur.filter((x) => x.id !== p.id))}
                style={{ position: 'absolute', top: 2, right: 2, background: 'var(--k)', color: 'var(--paper)', border: 0, width: 18, height: 18, lineHeight: '16px', fontSize: 11 }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      <details style={{ marginTop: 8 }}>
        <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--k-soft)' }}>补充节次时间或粘贴文字课表（可选）</summary>
        <label className="field" style={{ marginTop: 6 }}>
          <textarea
            rows={2}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder="例如：Period 1 08:00-08:40, Period 2 08:45-09:25… 或直接粘贴教务系统文字课表"
          />
        </label>
      </details>

      <div className="actions" style={{ marginTop: 10 }}>
        <button className="btn-ink solid" type="button" disabled={parsing || (!previews.length && !rawText.trim())} onClick={() => void runParse()}>
          {parsing ? 'AI 识别中…' : rows ? '重新识别' : '开始 AI 识别课表'}
        </button>
      </div>

      {status && <div className="note">{status}</div>}
      {error && <div className="warn">⚠️ {error}</div>}
      {notes.length > 0 && <div className="note">AI 备注：{notes.join('；')}</div>}

      {rows && (
        <section style={{ marginTop: 12 }}>
          {conflictGroups.length > 0 && (
            <div
              style={{
                border: '1.8px solid var(--k)',
                padding: '10px 12px',
                marginBottom: 12,
                background: overlapIndices.size > 0 ? 'rgba(255, 72, 176, 0.11)' : 'rgba(0, 169, 92, 0.12)',
              }}
            >
              <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 6 }}>
                {overlapIndices.size > 0
                  ? `🎯 检测到 ${conflictGroups.length} 组走班 / 选修课冲突（点一下选你上的那门，自动同步全周并取消同组别班）：`
                  : `✓ 走班选课已全部配平，当前已选 ${selectedCount} 节课，零重叠冲突！`}
              </div>
              <div style={{ display: 'grid', gap: 8 }}>
                {conflictGroups.map((grp, gi) => {
                  const activeTitles = new Set(grp.rowIndices.filter((idx) => selectedFlags[idx]).map((idx) => rows[idx].title.trim().toLowerCase()));
                  const singlePicked = activeTitles.size === 1 ? [...activeTitles][0] : null;
                  const nonePicked = activeTitles.size === 0;
                  return (
                    <div key={grp.id} style={{ borderTop: gi ? '1px dashed var(--k-faint)' : undefined, paddingTop: gi ? 6 : 0 }}>
                      <div className="mono" style={{ fontSize: 10.5, color: 'var(--k-soft)', marginBottom: 4 }}>
                        第 {gi + 1} 组 · {grp.weekdays.map((w) => WEEKDAY_ZH[w]).join(' / ')} · {grp.sampleTime}
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                        {grp.options.map((opt) => {
                          const isPicked = singlePicked === opt.title.trim().toLowerCase();
                          return (
                            <button
                              key={opt.title}
                              type="button"
                              className={`tool${isPicked ? ' on' : ''}`}
                              style={{ padding: '3px 8px', fontSize: 11.5, textTransform: 'none' }}
                              onClick={() => setSelectedFlags((cur) => applyElectiveChoice(rows, cur, grp, opt.title))}
                            >
                              {isPicked ? '✓ ' : ''}
                              {opt.title}
                              {opt.count > 1 ? ` (${opt.count}节)` : ''}
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          className={`tool${nonePicked ? ' on' : ''}`}
                          style={{ padding: '3px 8px', fontSize: 11, textTransform: 'none', borderStyle: 'dashed' }}
                          onClick={() => setSelectedFlags((cur) => applyElectiveChoice(rows, cur, grp, null))}
                        >
                          {nonePicked ? '✓ ' : ''}这节不上/自习
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
            <h5 style={{ margin: 0 }}>
              课程明细（已勾选 {selectedCount} / {rows.length} 节 · {modelUsed}）
              {overlapIndices.size > 0 && <span style={{ color: '#b42318', marginLeft: 8 }}>⚠️ 标红行仍有重叠</span>}
            </h5>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
            <button type="button" className={`tool${dayFilter === 'all' ? ' on' : ''}`} style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => setDayFilter('all')}>
              全部 ({rows.length})
            </button>
            <button type="button" className={`tool${dayFilter === 'selected' ? ' on' : ''}`} style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => setDayFilter('selected')}>
              仅看已选 ({selectedCount})
            </button>
            {[1, 2, 3, 4, 5, 6, 0].map((w) => {
              const cnt = dayCounts.get(w) ?? 0;
              if (!cnt) return null;
              return (
                <button key={w} type="button" className={`tool${dayFilter === w ? ' on' : ''}`} style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => setDayFilter(w)}>
                  {WEEKDAY_ZH[w]} ({cnt})
                </button>
              );
            })}
          </div>
          <div style={{ maxHeight: 240, overflow: 'auto', border: '1.5px solid var(--k)', padding: 8, background: 'rgba(255,252,244,.65)' }}>
            {rows.map((r, i) => {
              const checked = !!selectedFlags[i];
              if (dayFilter === 'selected' && !checked) return null;
              if (typeof dayFilter === 'number' && r.weekday !== dayFilter) return null;
              const isOverlap = overlapIndices.has(i);
              return (
                <div
                  key={i}
                  className="frow"
                  style={{
                    marginBottom: 6,
                    alignItems: 'center',
                    gap: 6,
                    opacity: checked ? 1 : 0.4,
                    padding: isOverlap ? '3px 4px' : undefined,
                    background: isOverlap ? 'rgba(255, 72, 176, 0.14)' : undefined,
                    borderLeft: isOverlap ? '3px solid var(--pink)' : undefined,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    aria-label={`选择 ${r.title}`}
                    onChange={(e) => setSelectedFlags((cur) => cur.map((v, j) => (j === i ? e.target.checked : v)))}
                  />
                  <select aria-label="星期" value={r.weekday} onChange={(e) => updateRow(i, { weekday: +e.target.value })} style={{ width: 72, flex: '0 0 auto' }}>
                    {[1, 2, 3, 4, 5, 6, 0].map((w) => (
                      <option key={w} value={w}>
                        {WEEKDAY_ZH[w]}
                      </option>
                    ))}
                  </select>
                  <input aria-label="开始" type="time" value={r.start} onChange={(e) => updateRow(i, { start: e.target.value })} style={{ width: 90, flex: '0 0 auto' }} />
                  <span>–</span>
                  <input aria-label="结束" type="time" value={r.end} onChange={(e) => updateRow(i, { end: e.target.value })} style={{ width: 90, flex: '0 0 auto' }} />
                  <input aria-label="课程名" value={r.title} onChange={(e) => updateRow(i, { title: e.target.value })} placeholder="课程名" style={{ flex: '2 1 115px' }} />
                  <input aria-label="科目" list="cf-import-subjects" value={r.subject} onChange={(e) => updateRow(i, { subject: e.target.value })} placeholder="科目" style={{ flex: '1.4 1 105px' }} />
                  <input aria-label="教室" value={r.location} onChange={(e) => updateRow(i, { location: e.target.value })} placeholder="教室" style={{ flex: '0.8 1 60px' }} />
                  <select aria-label="类型" value={r.kind} onChange={(e) => updateRow(i, { kind: e.target.value as 'school' | 'external' })} style={{ width: 74, flex: '0 0 auto' }}>
                    <option value="school">校内课</option>
                    <option value="external">校外课</option>
                  </select>
                </div>
              );
            })}
            <datalist id="cf-import-subjects">
              {props.subjects.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </div>
          <div className="actions" style={{ marginTop: 10, alignItems: 'center', justifyContent: 'space-between' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <input type="checkbox" checked={replaceSchool} onChange={(e) => setReplaceSchool(e.target.checked)} />
              替换现有校内课表（清空旧课表并导入已勾选的课）
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                className="btn-ink"
                type="button"
                onClick={() => {
                  setRows((cur) => [...(cur ?? []), { title: 'AP Calculus BC', subject: 'AP Calculus BC', weekday: typeof dayFilter === 'number' ? dayFilter : 1, start: '08:00', end: '09:00', location: '', kind: 'school' }]);
                  setSelectedFlags((cur) => [...cur, true]);
                }}
              >
                + 加一节
              </button>
              <button className="btn-ink solid" type="button" disabled={saving || !selectedCount} onClick={() => void confirmImport()}>
                {saving ? '导入中…' : `✓ 确认导入已选的 ${selectedCount} 节课`}
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
