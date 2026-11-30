import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { FILTER_DEFS, TEXTURE_CSS } from './lib/textures.ts';

const style = document.createElement('style');
style.textContent = TEXTURE_CSS;
document.head.appendChild(style);
document.body.insertAdjacentHTML('afterbegin', FILTER_DEFS);

const el = document.getElementById('root')!;
if (!(window as any).ICAL) {
  el.innerHTML = '<p style="padding:24px;color:#f5ebd6">日历解析库没加载出来，请刷新一次页面。</p>';
} else {
  createRoot(el).render(<App />);
}
