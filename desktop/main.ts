// ClassFlow desktop (Windows / macOS): the same Express + SQLite server runs inside Electron's main process
// and the window loads it from 127.0.0.1. No WeChat — you type straight into the app's chat box.
import { app, BrowserWindow, Menu, shell } from 'electron';
import net from 'node:net';
import path from 'node:path';
import type { Server } from 'node:http';
import { createApp } from '../server/app.ts';
import { Store } from '../server/store.ts';

const PREFERRED_PORT = 38460; // fixed so the page keeps one origin (focus timer, service worker) across launches

if (!app.requestSingleInstanceLock()) app.quit();
// Windows groups taskbar buttons (and picks their icon) by this ID; it must match `appId` in electron-builder.yml.
if (process.platform === 'win32') app.setAppUserModelId('app.classflow.desktop');

function freePort(preferred: number): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => {
      const t = net.createServer();
      t.listen(0, '127.0.0.1', () => {
        const p = (t.address() as net.AddressInfo).port;
        t.close(() => resolve(p));
      });
    });
    s.listen(preferred, '127.0.0.1', () => s.close(() => resolve(preferred)));
  });
}

let win: BrowserWindow | null = null;
let server: Server | null = null;

async function start() {
  const store = new Store(path.join(app.getPath('userData'), 'classflow.db'));
  const port = await freePort(PREFERRED_PORT);
  const { app: web, svc } = createApp(store, {
    staticDir: path.join(__dirname, 'web'),
    port: () => port,
    features: { wechat: false, desktop: true },
  });
  svc.data(); // first launch: demo notebook
  await new Promise<void>((r) => {
    server = web.listen(port, '127.0.0.1', () => r());
  });

  const sync = async () => {
    try {
      await svc.syncAll();
    } catch (e) {
      console.warn('[sync]', e);
    }
    setTimeout(sync, Math.max(5, store.config().syncIntervalMin) * 60_000);
  };
  setTimeout(sync, 30_000);

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      { label: '编辑', submenu: [{ role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' }, { type: 'separator' }, { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' }] },
      { label: '视图', submenu: [{ role: 'reload', label: '刷新' }, { role: 'resetZoom', label: '实际大小' }, { role: 'zoomIn', label: '放大' }, { role: 'zoomOut', label: '缩小' }, { type: 'separator' }, { role: 'togglefullscreen', label: '全屏' }] },
      { label: '帮助', submenu: [{ label: '打开数据文件夹', click: () => shell.openPath(app.getPath('userData')) }, { role: 'toggleDevTools', label: '开发者工具' }] },
    ]),
  );

  win = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 420,
    minHeight: 600,
    backgroundColor: '#f3efe4',
    title: 'ClassFlow',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  const origin = `http://127.0.0.1:${port}`;
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(origin)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(origin)) {
      e.preventDefault();
      void shell.openExternal(url);
    }
  });
  await win.loadURL(origin);
}

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});
app.whenReady().then(start).catch((e) => {
  console.error(e);
  app.quit();
});
app.on('window-all-closed', () => {
  server?.close();
  app.quit();
});
