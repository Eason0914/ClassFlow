export interface UploadPreview {
  id: string;
  name: string;
  dataUrl: string;
  extractedText?: string;
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result ?? ''));
    fr.onerror = () => reject(new Error('无法读取文件'));
    fr.readAsDataURL(blob);
  });
}

/**
 * Keep crisp PNG/WebP screenshots lossless when within 2600px and 2.5MB so tiny table fonts
 * never suffer JPEG ringing artifacts; downscale oversized phone photos gently at high quality.
 */
export async function fileToSharpDataUrl(file: File | Blob, maxEdge = 2400): Promise<string> {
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
    const png = canvas.toDataURL('image/png');
    if (png.length <= 2_600_000) return png;
    return canvas.toDataURL('image/jpeg', 0.94);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function extractPageText(page: any): Promise<string> {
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
    return [...lines.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([, items]) => items.sort((a, b) => a.x - b.x).map((i) => i.str).join(' | '))
      .join('\n')
      .slice(0, 8000);
  } catch {
    return '';
  }
}

/**
 * Render up to `maxImagePages` crisp page previews AND extract embedded vector text from up to
 * `maxTextPages` pages (ideal for multi-page ManageBac Report Cards and dense timetables).
 */
export async function pdfToHybridPages(
  file: File,
  maxImagePages = 3,
  maxTextPages = maxImagePages,
): Promise<{ pages: UploadPreview[]; extraText: string }> {
  const pdfjs: any = await import('pdfjs-dist');
  const workerMod: any = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
  const buf = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
  const imgCount = Math.min(doc.numPages, Math.max(0, maxImagePages));
  const txtCount = Math.min(doc.numPages, Math.max(imgCount, maxTextPages));
  const pages: UploadPreview[] = [];
  const extraParts: string[] = [];

  for (let p = 1; p <= txtCount; p++) {
    const page = await doc.getPage(p);
    const extractedText = await extractPageText(page);
    if (p <= imgCount) {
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
      const png = canvas.toDataURL('image/png');
      const dataUrl = png.length <= 2_600_000 ? png : canvas.toDataURL('image/jpeg', 0.94);
      pages.push({
        id: `${Date.now()}-${p}-${Math.random().toString(36).slice(2, 6)}`,
        name: `${file.name} (第 ${p} 页)`,
        dataUrl,
        extractedText: extractedText || undefined,
      });
    } else if (extractedText) {
      extraParts.push(`[${file.name} 第 ${p} 页]\n${extractedText}`);
    }
  }
  return { pages, extraText: extraParts.join('\n---\n') };
}
