import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  root: path.resolve(__dirname, 'web'),
  plugins: [react()],
  server: {
    port: 5180,
    host: true,
    fs: { allow: [path.resolve(__dirname)] },
    proxy: { '/api': 'http://127.0.0.1:3460' },
  },
  build: { outDir: path.resolve(__dirname, 'dist-web'), emptyOutDir: true },
});
