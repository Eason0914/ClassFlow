import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ImportedGradeItem } from '../ops.ts';
import { fmtDate } from '../../../server/time.ts';
import { fileToSharpDataUrl, pdfToHybridPages, type UploadPreview } from '../lib/mediaUpload.ts';
import { Card } from './Modals.tsx';

const MAX_IMAGES = 6;
const MAX_PDF_TEXT_PAGES = 12;

export function GradeImportModal(props: {
  subjects: string[];
  parseGrades: (input: { images?: string[]; text?: string; defaultSubject?: string }) => Promise<{ grades: ImportedGradeItem[]; notes: string[]; model: string }>;
  onImport: (opts: { replace: boolean; dedupe: boolean; grades: ImportedGradeItem[] }) => Promise<string | null>;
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
  const [rows, setRows] = useState<ImportedGradeItem[] | null>(null);
  const [subjFilter, setSubjFilter] = useState<string>('all');
  const [notes, setNotes] = useState<string[]>([]);
  const [modelUsed, setModelUsed] = useState<string>('');
  const [dedupe, setDedupe] = useState(true);
  const [replaceAll, setReplaceAll] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const addFiles = async (files: FileList | File[]) => {
    setError(null);
    const arr = Array.from(files);
    if (!arr.length) return;
    const nextImgs: UploadPreview[] = [];
    const nextExtraTexts: string[] = [];
    const appendedRawTexts: string[] = [];
    try {
      for (const f of arr) {
        const lower = f.name.toLowerCase();
        if (f.type === 'application/pdf' || lower.endsWith('.pdf')) {
          const remain = Math.max(0, MAX_IMAGES - previews.length - nextImgs.length);
          setStatus(`正在提取成绩单 PDF「${f.name}」的文字与高清页面…`);
          const { pages, extraText } = await pdfToHybridPages(f, remain, MAX_PDF_TEXT_PAGES);
          nextImgs.push(...pages);
          if (extraText) nextExtraTexts.push(extraText);
        } else if (f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(lower)) {
          if (previews.length + nextImgs.length >= MAX_IMAGES) continue;
          setStatus(`正在处理成绩截图「${f.name}」…`);
          const dataUrl = await fileToSharpDataUrl(f);
          nextImgs.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name: f.name || '成绩截图', dataUrl });
        } else if (/\.(csv|tsv|txt)$/i.test(lower) || f.type.startsWith('text/')) {
          setStatus(`正在读取表格文本「${f.name}」…`);
          const txt = await f.text();
          if (txt.trim()) appendedRawTexts.push(`[${f.name}]\n${txt.trim()}`);
        } else {
          setError(`不支持的文件格式：${f.name}（请上传 PDF、截图或 CSV/TXT）`);
        }
      }
      if (nextImgs.length) setPreviews((cur) => [...cur, ...nextImgs].slice(0, MAX_IMAGES));
      if (nextExtraTexts.length) setExtraPdfText((cur) => [cur, ...nextExtraTexts].filter(Boolean).join('\n---\n'));
      if (appendedRawTexts.length) setRawText((cur) => [cur.trim(), ...appendedRawTexts].filter(Boolean).join('\n\n'));
    } catch (e: any) {
      setError(e?.message ?? '读取文件失败');
    } finally {
      setStatus(null);
    }
  };

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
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
    setStatus('AI 正在提取历史成绩、日期与满分（自动跳过未出分项与网页杂项）…');
    try {
      const r = await props.parseGrades({
        images: previews.map((p) => p.dataUrl),
        text: combinedText || undefined,
        defaultSubject: defaultSubject || undefined,
      });
      setRows(r.grades);
      setSubjFilter('all');
      setNotes(r.notes ?? []);
      setModelUsed(r.model);
      setStatus(`✓ 已识别出 ${r.grades.length} 条历史成绩（使用 ${r.model}），核对后点击下方「确认导入」`);
    } catch (e: any) {
      setError(e?.message ?? '成绩识别失败');
      setStatus(null);
    } finally {
      setParsing(false);
    }
  };

  const updateRow = (idx: number, patch: Partial<ImportedGradeItem>) => {
    setRows((cur) => (cur ? cur.map((r, i) => (i === idx ? { ...r, ...patch } : r)) : cur));
  };

  const subjCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows ?? []) m.set(r.subject, (m.get(r.subject) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [rows]);

  const confirmImport = async () => {
    if (!rows?.length) return;
    setSaving(true);
    setError(null);
    const err = await props.onImport({ replace: replaceAll, dedupe, grades: rows });
    setSaving(false);
    if (err) setError(err);
    else props.onClose();
  };

  const clearUploads = () => {
    setPreviews([]);
    setExtraPdfText('');
    setRows(null);
    setStatus(null);
  };

  return (
    <Card title="一键导入 ManageBac / 历史成绩" onClose={props.onClose} wide>
      <div
        className="note"
        style={{
          marginTop: 0,
          padding: '8px 10px',
          border: '1.5px solid var(--k)',
          background: 'rgba(255, 232, 0, 0.22)',
        }}
      >
        <strong>不用交 ManageBac 密码，3 种方式任选（零风险）：</strong>
        <br />
        1. <strong>最准最快（推荐）</strong>：打开 ManageBac 某门课的 <code>Tasks &amp; Units</code> 或 <code>Gradebook</code>，按 <strong>Ctrl+A / Cmd+A → Ctrl+C</strong> 全选复制，直接粘贴进下方文本框；
        <br />
        2. <strong>整学期成绩单 PDF</strong>：在 ManageBac 的 <code>Reports</code> 下载 Term Report PDF（或网页 <code>Ctrl+P</code> 另存为 PDF），直接上传，最多自动读 12 页；
        <br />
        3. <strong>截图 / CSV</strong>：上传或直接 <strong>Ctrl+V / Cmd+V</strong> 粘贴成绩截图（最多 {MAX_IMAGES} 张），也支持 CSV/TXT。
      </div>

      <div className="frow" style={{ marginTop: 10, alignItems: 'center' }}>
        <div className="actions" style={{ marginTop: 0 }}>
          <button className="btn-ink solid" type="button" disabled={parsing} onClick={() => fileRef.current?.click()}>
            上传成绩单 PDF / 截图 / CSV
          </button>
          {(previews.length > 0 || extraPdfText) && (
            <button className="btn-ink" type="button" disabled={parsing} onClick={clearUploads}>
              清空已选文件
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
          默认科目（只粘单科页面时选一下更稳）
          <select value={defaultSubject} onChange={(e) => setDefaultSubject(e.target.value)}>
            <option value="">自动识别（适合多科成绩单 / Reports）</option>
            {props.subjects.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
      </div>

      {previews.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 10 }}>
          {previews.map((p) => (
            <div key={p.id} style={{ border: '1.6px solid var(--k)', padding: 4, background: 'var(--paper)', width: 132, position: 'relative' }}>
              <img src={p.dataUrl} alt={p.name} style={{ width: '100%', height: 84, objectFit: 'cover', display: 'block' }} />
              <div className="mono" style={{ fontSize: 10, marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={p.name}>
                {p.name}
                {p.extractedText ? ' · 含文字' : ''}
              </div>
              <button
                type="button"
                aria-label={`移除 ${p.name}`}
                onClick={() => setPreviews((cur) => cur.filter((x) => x.id !== p.id))}
                style={{ position: 'absolute', top: 2, right: 2, background: 'var(--k)', color: 'var(--paper)', border: 0, width: 20, height: 20, lineHeight: '18px', fontSize: 12 }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      {extraPdfText && <div className="note">已同时提取 PDF 后续页的纯文字内容（合并进本次识别）。</div>}

      <label className="field" style={{ marginTop: 10 }}>
        直接粘贴 ManageBac 页面全文 / 成绩表格（支持一次粘贴多门课，不用手动删菜单杂字）
        <textarea
          rows={4}
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
          placeholder="在 ManageBac 成绩页按 Ctrl+A / Cmd+A → Ctrl+C，然后粘到这里。支持 94%、46/50、18/20、6/7、5/5、A- 等各种打分制，会自动跳过 N/A 和未出分的作业。"
        />
      </label>

      <div className="actions" style={{ marginTop: 10 }}>
        <button className="btn-ink solid" type="button" disabled={parsing || (!previews.length && !rawText.trim() && !extraPdfText.trim())} onClick={() => void runParse()}>
          {parsing ? 'AI 提取成绩中…' : rows ? '重新识别' : '开始 AI 提取成绩'}
        </button>
      </div>

      {status && <div className="note">{status}</div>}
      {error && <div className="warn">⚠️ {error}</div>}
      {notes.length > 0 && <div className="note">AI 备注：{notes.join('；')}</div>}

      {rows && (
        <section style={{ marginTop: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
            <h5 style={{ margin: 0 }}>
              识别结果预览（共 {rows.length} 条 · {subjCounts.length} 门科目 · {modelUsed}）
            </h5>
          </div>
          {subjCounts.length > 1 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
              <button type="button" className={`tool${subjFilter === 'all' ? ' on' : ''}`} style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => setSubjFilter('all')}>
                全部 ({rows.length})
              </button>
              {subjCounts.map(([subj, cnt]) => (
                <button key={subj} type="button" className={`tool${subjFilter === subj ? ' on' : ''}`} style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => setSubjFilter(subj)}>
                  {subj} ({cnt})
                </button>
              ))}
            </div>
          )}
          <div style={{ maxHeight: 280, overflow: 'auto', border: '1.5px solid var(--k)', padding: 8, background: 'rgba(255,252,244,.65)' }}>
            {rows.map((r, i) => {
              if (subjFilter !== 'all' && r.subject !== subjFilter) return null;
              return (
                <div key={i} className="frow" style={{ marginBottom: 6, alignItems: 'center', gap: 6 }}>
                  <input aria-label="日期" type="date" value={r.date} onChange={(e) => updateRow(i, { date: e.target.value })} style={{ width: 132, flex: '0 0 auto' }} />
                  <input aria-label="科目" list="cf-grade-subjects" value={r.subject} onChange={(e) => updateRow(i, { subject: e.target.value })} placeholder="科目" style={{ flex: '1.5 1 130px' }} />
                  <input
                    aria-label="分数"
                    type="number"
                    step="any"
                    value={r.score}
                    onChange={(e) => {
                      const v = parseFloat(e.target.value);
                      if (isFinite(v)) updateRow(i, { score: v });
                    }}
                    style={{ width: 66, flex: '0 0 auto' }}
                  />
                  <span>/</span>
                  <input
                    aria-label="满分"
                    type="number"
                    step="any"
                    value={r.max}
                    onChange={(e) => {
                      const v = parseFloat(e.target.value);
                      if (isFinite(v) && v > 0) updateRow(i, { max: v });
                    }}
                    style={{ width: 62, flex: '0 0 auto' }}
                  />
                  <input aria-label="备注" value={r.note} onChange={(e) => updateRow(i, { note: e.target.value })} placeholder="测验/作业名" style={{ flex: '2 1 140px' }} />
                  <button className="btn-ink red" type="button" onClick={() => setRows((cur) => (cur ? cur.filter((_, j) => j !== i) : cur))} style={{ padding: '4px 8px' }}>
                    删
                  </button>
                </div>
              );
            })}
            <datalist id="cf-grade-subjects">
              {props.subjects.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </div>
          <div className="actions" style={{ marginTop: 10, alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input type="checkbox" checked={dedupe} onChange={(e) => setDedupe(e.target.checked)} disabled={replaceAll} />
                自动跳过已导入的重复成绩（反复同步 ManageBac 不会重复）
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                <input type="checkbox" checked={replaceAll} onChange={(e) => setReplaceAll(e.target.checked)} />
                清空旧成绩后全新导入（可随时点顶部「↩ 撤销」）
              </label>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                className="btn-ink"
                type="button"
                onClick={() =>
                  setRows((cur) => [
                    ...(cur ?? []),
                    {
                      subject: defaultSubject || (subjFilter !== 'all' ? subjFilter : props.subjects[0] || 'AP Calculus BC'),
                      score: 90,
                      max: 100,
                      date: fmtDate(new Date()),
                      note: '测验',
                    },
                  ])
                }
              >
                + 加一条
              </button>
              <button className="btn-ink solid" type="button" disabled={saving || !rows.length} onClick={() => void confirmImport()}>
                {saving ? '导入中…' : `确认导入 ${rows.length} 条成绩`}
              </button>
            </div>
          </div>
        </section>
      )}
    </Card>
  );
}
