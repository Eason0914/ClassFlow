import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../artifact-riso/src/styles.css';
import { TEXTURE_CSS } from '../../artifact-riso/src/textures.ts';
import { AuthGate } from './AuthGate.tsx';

const style = document.createElement('style');
style.textContent = TEXTURE_CSS;
document.head.appendChild(style);

createRoot(document.getElementById('root')!).render(<AuthGate />);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => undefined));
}
