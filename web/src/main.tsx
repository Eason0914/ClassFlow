import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../artifact-riso/src/styles.css';
import { App } from '../../artifact-riso/src/App.tsx';
import { serverBackend } from '../../artifact-riso/src/backend.ts';
import { TEXTURE_CSS } from '../../artifact-riso/src/textures.ts';

const style = document.createElement('style');
style.textContent = TEXTURE_CSS;
document.head.appendChild(style);

createRoot(document.getElementById('root')!).render(<App backend={serverBackend()} />);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => undefined));
}
