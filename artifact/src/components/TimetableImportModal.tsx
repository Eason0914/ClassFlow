import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ImportedCourseItem } from '../ops.ts';
import { hmToMin, WEEKDAY_ZH } from '../../../server/time.ts';
import { Card } from './Modals.tsx';

interface UploadPreview {
  id: string;
  name: string;
  dataUrl: string;
  extractedText?: string;
}

const MAX_IMAGES = 4;

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result ?? ''));
    fr.onerror = () => reject(new Error('无法读取文件'));
    fr.readAsDataURL(blob);
  });
}

/**
 * Keep crisp PNG/WebP timetable screenshots lossless when within 2600px and 2.5MB so tiny table fonts
 * never suffer JPEG ringing artifacts; downscale oversized phone photos gently at high quality.
 */
async function fileToSharpDataUrl(file: File | Blob, maxEdge = 2400): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法读取这张图片'));
      el.src = url;
    });
    const maxDim = Math.max(img.naturalWidth || 1, img.naturalHeight || 1);
    const mime = file.type.toLowerCase();
    if ((mime === 'image/png' || mime === 'image/webp') && maxDim <= 2600 && file.size <= 2_500_000) {
      return await blobToDataUrl(file);
    }
    const scale = Math.min(1, maxEdge / maxDim);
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
    // Prefer lossless PNG for crisp table screenshots if small enough; fallback to high-quality JPEG
    const png = canvas.toDataURL('image/png');
    if (png.length <= 2_600_000) return png;
    return canvas.toDataURL('image/jpeg', 0.94);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function pdfToHybridPages(file: File, maxPages = 3): Promise<UploadPreview[]> {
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
    const scale = Math.min(2.6, 2200 / Math.max(vp1.width || 1, vp1.height || 1));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('浏览器不支持 PDF 渲染');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;

    // Also extract embedded selectable text grouped roughly by visual row for zero-typo names & times
    let extractedText = '';
    try {
      const tc = await page.getTextContent();
      const lines = new Map<number, { x: number; str: string }[]>();
      for (const it of tc.items ?? []) {
        const s = String(it?.str ?? '').trim();
        if (!s) continue;
        const yBucket = Math.round((it.transform?.[5] ?? 0) / 6) * 6;
        const x = it.transform?.[4] ?? 0;
        const arr = lines.get(yBucket) ?? [];
        arr.push({ x, str: s });
        lines.set(yBucket, arr);
      }
      extractedText = [...lines.entries()]
        .sort((a, b) => b[0] - a[0])
        .map(([, items]) => items.sort((a, b) => a.x - b.x).map((i) => i.str).join(' | '))
        .join('\n')
        .slice(0, 6000);
    } catch {
      /* scanned PDF without embedded text — vision image alone handles it */
    }

    const png = canvas.toDataURL('image/png');
    const dataUrl = png.length <= 2_600_000 ? png : canvas.toDataURL('image/jpeg', 0.94);
    out.push({
      id: `${Date.now()}-${p}-${Math.random().toString(36).slice(2, 6)}`,
      name: `${file.name} (第 ${p} 页)`,
      dataUrl,
      extractedText: extractedText || undefined,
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
  const [dayFilter, setDayFilter] = useState<number | 'all'>('all');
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
          setStatus(`正在高清渲染并提取 PDF「${f.name}」…`);
          const pages = await pdfToHybridPages(f, MAX_IMAGES - previews.length - next.length);
          next.push(...pages);
        } else if (f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(f.name)) {
          setStatus(`正在保留高清文字处理图片「${f.name}」…`);
          const dataUrl = await fileToSharpDataUrl(f);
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
    setStatus('AI 正在按节次与星期列解析课表（复杂大图约需 8–25 秒，失败会自动切换备用模式）…');
    try {
      const pdfTexts = previews.map((p) => p.extractedText).filter(Boolean).join('\n---\n');
      const combinedText = [rawText.trim(), pdfTexts].filter(Boolean).join('\n\n');
      const r = await props.parseTimetable({
        images: previews.map((p) => p.dataUrl),
        text: combinedText || undefined,
      });
      setRows(r.courses);
      setDayFilter('all');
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

  const overlapIndices = useMemo(() => {
    const bad = new Set<number>();
    if (!rows) return bad;
    for (let i = 0; i < rows.length; i++) {
      for (let j = i + 1; j < rows.length; j++) {
        const a = rows[i];
        const b = rows[j];
        if (a.weekday !== b.weekday) continue;
        if (!/^\d{2}:\d{2}$/.test(a.start) || !/^\d{2}:\d{2}$/.test(a.end) || !/^\d{2}:\d{2}$/.test(b.start) || !/^\d{2}:\d{2}$/.test(b.end)) continue;
        if (hmToMin(a.start) < hmToMin(b.end) && hmToMin(a.end) > hmToMin(b.start)) {
          bad.add(i);
          bad.add(j);
        }
      }
    }
    return bad;
  }, [rows]);

  const dayCounts = useMemo(() => {
    const m = new Map<number, number>();
    for (const r of rows ?? []) m.set(r.weekday, (m.get(r.weekday) ?? 0) + 1);
    return m;
  }, [rows]);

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
        上传高清课表截图（PNG/JPG/WebP）或 PDF（最多 {MAX_IMAGES} 页，自动提取 PDF 文字 + 高清图联合识别），也支持 <strong>Ctrl+V / Cmd+V</strong> 粘贴截图。<strong>小贴士</strong>：如果整周课表字特别小，可以拆成 2 张局部截图（如周一~三 + 周四~五）一起上传，或者直接从教务网页 / Excel 复制文字粘到下方输入框，准确率最高。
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

      <label className="field" style={{ marginTop: 10 }}>
        补充节次时间或直接粘贴教务系统 / Excel 课表文字（可选，能显著提高复杂图准确率）
        <textarea
          rows={2}
          value={rawText}
          onChange={(e) => setRawText(e.target.value)}
          placeholder="例如：P1 08:00-08:45, P2 08:55-09:40… 或直接粘贴整张网页/Excel 课表"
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
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
            <h5 style={{ margin: 0 }}>
              识别结果预览（共 {rows.length} 节 · {modelUsed}）
              {overlapIndices.size > 0 && <span style={{ color: '#b42318', marginLeft: 8 }}>⚠️ 标红行有时间重叠（日历已支持并排显示，也可直接改时间）</span>}
            </h5>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
            <button type="button" className={`tool${dayFilter === 'all' ? ' on' : ''}`} style={{ padding: '2px 8px', fontSize: 11 }} onClick={() => setDayFilter('all')}>
              全部 ({rows.length})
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
          <div style={{ maxHeight: 280, overflow: 'auto', border: '1.5px solid var(--k)', padding: 8, background: 'rgba(255,252,244,.65)' }}>
            {rows.map((r, i) => {
              if (dayFilter !== 'all' && r.weekday !== dayFilter) return null;
              const isOverlap = overlapIndices.has(i);
              return (
                <div
                  key={i}
                  className="frow"
                  style={{
                    marginBottom: 6,
                    alignItems: 'center',
                    gap: 6,
                    padding: isOverlap ? '3px 4px' : undefined,
                    background: isOverlap ? 'rgba(255, 72, 176, 0.14)' : undefined,
                    borderLeft: isOverlap ? '3px solid var(--pink)' : undefined,
                  }}
                >
                  <select aria-label="星期" value={r.weekday} onChange={(e) => updateRow(i, { weekday: +e.target.value })} style={{ width: 74, flex: '0 0 auto' }}>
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
                  <input aria-label="科目" list="cf-import-subjects" value={r.subject} onChange={(e) => updateRow(i, { subject: e.target.value })} placeholder="科目" style={{ flex: '1.5 1 110px' }} />
                  <input aria-label="教室" value={r.location} onChange={(e) => updateRow(i, { location: e.target.value })} placeholder="教室" style={{ flex: '1 1 70px' }} />
                  <select aria-label="类型" value={r.kind} onChange={(e) => updateRow(i, { kind: e.target.value as 'school' | 'external' })} style={{ width: 76, flex: '0 0 auto' }}>
                    <option value="school">校内课</option>
                    <option value="external">校外课</option>
                  </select>
                  <button className="btn-ink red" type="button" onClick={() => setRows((cur) => (cur ? cur.filter((_, j) => j !== i) : cur))} style={{ padding: '4px 8px' }}>
                    删
                  </button>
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
              替换现有校内课表（清空旧/演示课表并导入这份）
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                className="btn-ink"
                type="button"
                onClick={() => setRows((cur) => [...(cur ?? []), { title: 'AP Calculus BC', subject: 'AP Calculus BC', weekday: dayFilter === 'all' ? 1 : dayFilter, start: '08:00', end: '09:00', location: '', kind: 'school' }])}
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
