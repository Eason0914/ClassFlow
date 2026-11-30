import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { artifactBackend } from './backend.ts';
import { TEXTURE_CSS } from './textures.ts';

const style = document.createElement('style');
style.textContent = TEXTURE_CSS;
document.head.appendChild(style);
const el = document.getElementById('root')!;
if (!(window as any).ICAL) el.innerHTML = '<p style="padding:24px">日历解析库没加载出来，请刷新一次页面。</p>';
else createRoot(el).render(<App backend={artifactBackend()} />);
