import React, { useEffect, useRef, useState } from 'react';
import type { ImportedCourseItem } from '../ops.ts';
import { WEEKDAY_ZH } from '../../../server/time.ts';
import { Card } from './Modals.tsx';

interface UploadPreview {
  id: string;
  name: string;
  dataUrl: string;
}

const MAX_IMAGES = 4;

async function fileToResizedDataUrl(file: File | Blob, maxEdge = 1800): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法读取这张图片'));
      el.src = url;
    });
    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器不支持画布处理');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', 0.88);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function pdfToImages(file: File, maxPages = 3): Promise<UploadPreview[]> {
  const pdfjs: any = await import('pdfjs-dist');
  const workerMod: any = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
  const buf = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  const count = Math.min(doc.numPages, maxPages);
  const out: UploadPreview[] = [];
  for (let p = 1; p <= count; p++) {
    const page = await doc.getPage(p);
    const vp1 = page.getViewport({ scale: 1 });
    const scale = Math.min(2.2, 1800 / Math.max(vp1.width || 1, vp1.height || 1));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器不支持 PDF 渲染');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    out.push({
      id: `${Date.now()}-${p}-${Math.random().toString(36).slice(2, 6)}`,
      name: `${file.name} (第 ${p} 页)`,
      dataUrl: canvas.toDataURL('image/jpeg', 0.88),
    });
  }
  return out;
}

export function TimetableImportModal(props: {
  subjects: string[];
  parseTimetable: (input: { images?: string[]; text?: string }) => Promise<{ courses: ImportedCourseItem[]; notes: string[]; model: string }>;
  onImport: (replaceSchool: boolean, courses: ImportedCourseItem[]) => Promise<string | null>;
  onClose: () => void;
}) {
  const [previews, setPreviews] = useState<UploadPreview[]>([]);
  const [rawText, setRawText] = useState('');
  const [parsing, setParsing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rows, setRows] = useState<ImportedCourseItem[] | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [modelUsed, setModelUsed] = useState<string>('');
  const [replaceSchool, setReplaceSchool] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);

  const addFiles = async (files: FileList | File[]) => {
    setError(null);
    const arr = Array.from(files);
    if (!arr.length) return;
    const next: UploadPreview[] = [];
    try {
      for (const f of arr) {
        if (previews.length + next.length >= MAX_IMAGES) break;
        if (f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')) {
          setStatus(`正在渲染 PDF「${f.name}」…`);
          const pages = await pdfToImages(f, MAX_IMAGES - previews.length - next.length);
          next.push(...pages);
        } else if (f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(f.name)) {
          setStatus(`正在处理图片「${f.name}」…`);
          const dataUrl = await fileToResizedDataUrl(f);
          next.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name: f.name || '课表截图', dataUrl });
        } else {
          setError(`不支持的文件格式：${f.name}（请上传 PNG/JPG/WebP 截图或 PDF）`);
        }
      }
      if (next.length) setPreviews((cur) => [...cur, ...next].slice(0, MAX_IMAGES));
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
    if (!previews.length && !rawText.trim()) return;
    setParsing(true);
    setError(null);
    setStatus('AI 正在读取课表结构与时间段（约 5–20 秒）…');
    try {
      const r = await props.parseTimetable({
        images: previews.map((p) => p.dataUrl),
        text: rawText.trim() || undefined,
      });
      setRows(r.courses);
      setNotes(r.notes ?? []);
      setModelUsed(r.model);
      setStatus(`✓ 已识别出 ${r.courses.length} 节课（使用 ${r.model}），核对无误后点击下方「确认导入」`);
    } catch (e: any) {
      setError(e?.message ?? '课表识别失败');
      setStatus(null);
    } finally {
      setParsing(false);
    }
  };

  const updateRow = (idx: number, patch: Partial<ImportedCourseItem>) => {
    setRows((cur) => (cur ? cur.map((r, i) => (i === idx ? { ...r, ...patch } : r)) : cur));
  };

  const confirmImport = async () => {
    if (!rows?.length) return;
    setSaving(true);
    setError(null);
    const err = await props.onImport(replaceSchool, rows);
    setSaving(false);
    if (err) setError(err);
    else props.onClose();
  };

  return (
    <Card title="一键 AI 导入课表（截图 / PDF / 文本）" onClose={props.onClose} wide>
      <p className="note" style={{ marginTop: 0 }}>
        直接上传学校课表截图（PNG/JPG/WebP）或 PDF（最多 {MAX_IMAGES} 页），也可以直接按 <strong>Ctrl+V / Cmd+V</strong> 粘贴截图。PDF 会在浏览器本地转图再识别，不占服务器内存；识别后可先核对微调再写入周课表。
      </p>

      <div className="actions" style={{ marginTop: 8 }}>
        <button className="btn-ink solid" type="button" disabled={parsing || previews.length >= MAX_IMAGES} onClick={() => fileRef.current?.click()}>
          选择课表截图 / PDF
        </button>
        {previews.length > 0 && (
          <button className="btn-ink" type="button" disabled={parsing} onClick={() => { setPreviews([]); setRows(null); setStatus(null); }}>
            清空已选文件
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
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 10 }}>
          {previews.map((p) => (
            <div key={p.id} style={{ border: '1.6px solid var(--k)', padding: 4, background: 'var(--paper)', width: 140, position: 'relative' }}>
              <img src={p.dataUrl} alt={p.name} style={{ width: '100%', height: 90, objectFit: 'cover', display: 'block' }} />
              <div className="mono" style={{ fontSize: 10, marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={p.name}>
                {p.name}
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

      <label className="field" style={{ marginTop: 10 }}>
        补充说明或直接粘贴课表文字（可选）
        <textarea
          rows={2}
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
          placeholder="例如：第一节 08:00-09:15，第二节 09:25-10:40… 或直接粘贴学校教务系统文字课表"
        />
      </label>

      <div className="actions" style={{ marginTop: 10 }}>
        <button className="btn-ink solid" type="button" disabled={parsing || (!previews.length && !rawText.trim())} onClick={() => void runParse()}>
          {parsing ? 'AI 识别中…' : rows ? '重新识别' : '开始 AI 识别课表'}
        </button>
      </div>

      {status && <div className="note">{status}</div>}
      {error && <div className="warn">⚠️ {error}</div>}
      {notes.length > 0 && (
        <div className="note">
          AI 备注：{notes.join('；')}
        </div>
      )}

      {rows && (
        <section style={{ marginTop: 14 }}>
          <h5>识别结果预览（共 {rows.length} 节 · {modelUsed}）</h5>
          <div style={{ maxHeight: 280, overflow: 'auto', border: '1.5px solid var(--k)', padding: 8, background: 'rgba(255,252,244,.65)' }}>
            {rows.map((r, i) => (
              <div key={i} className="frow" style={{ marginBottom: 6, alignItems: 'center', gap: 6 }}>
                <select
                  aria-label="星期"
                  value={r.weekday}
                  onChange={(e) => updateRow(i, { weekday: +e.target.value })}
                  style={{ width: 74, flex: '0 0 auto' }}
                >
                  {[1, 2, 3, 4, 5, 6, 0].map((w) => (
                    <option key={w} value={w}>
                      {WEEKDAY_ZH[w]}
                    </option>
                  ))}
                </select>
                <input aria-label="开始" type="time" value={r.start} onChange={(e) => updateRow(i, { start: e.target.value })} style={{ width: 92, flex: '0 0 auto' }} />
                <span>–</span>
                <input aria-label="结束" type="time" value={r.end} onChange={(e) => updateRow(i, { end: e.target.value })} style={{ width: 92, flex: '0 0 auto' }} />
                <input aria-label="课程名" value={r.title} onChange={(e) => updateRow(i, { title: e.target.value })} placeholder="课程名" style={{ flex: '2 1 120px' }} />
                <input
                  aria-label="科目"
                  list="cf-import-subjects"
                  value={r.subject}
                  onChange={(e) => updateRow(i, { subject: e.target.value })}
                  placeholder="科目"
                  style={{ flex: '1.5 1 110px' }}
                />
                <input aria-label="教室" value={r.location} onChange={(e) => updateRow(i, { location: e.target.value })} placeholder="教室" style={{ flex: '1 1 70px' }} />
                <select aria-label="类型" value={r.kind} onChange={(e) => updateRow(i, { kind: e.target.value as 'school' | 'external' })} style={{ width: 76, flex: '0 0 auto' }}>
                  <option value="school">校内课</option>
                  <option value="external">校外课</option>
                </select>
                <button className="btn-ink red" type="button" onClick={() => setRows((cur) => (cur ? cur.filter((_, j) => j !== i) : cur))} style={{ padding: '4px 8px' }}>
                  删
                </button>
              </div>
            ))}
            <datalist id="cf-import-subjects">
              {props.subjects.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </div>
          <div className="actions" style={{ marginTop: 10, alignItems: 'center', justifyContent: 'space-between' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
              <input type="checkbox" checked={replaceSchool} onChange={(e) => setReplaceSchool(e.target.checked)} />
              替换现有校内课表（清空旧/演示课表并导入这份）
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                className="btn-ink"
                type="button"
                onClick={() => setRows((cur) => [...(cur ?? []), { title: 'AP Calculus BC', subject: 'AP Calculus BC', weekday: 1, start: '08:00', end: '09:00', location: '', kind: 'school' }])}
              >
                + 加一节
              </button>
              <button className="btn-ink solid" type="button" disabled={saving || !rows.length} onClick={() => void confirmImport()}>
                {saving ? '导入中…' : `确认导入 ${rows.length} 节课`}
              </button>
            </div>
          </div>
        </section>
      )}
    </Card>
  );
}
