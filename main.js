const { app, BrowserWindow, WebContentsView, ipcMain, session, webContents } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const fs = require('fs');
const https = require('https');
const ejs = require('ejs');

const devToolsViews = new Map();
let mainWin = null;

// Configure Auto-Updater
autoUpdater.autoDownload = true;
autoUpdater.autoInstallOnAppQuit = true;

function sendUpdateStatus(payload) {
  if (mainWin && !mainWin.isDestroyed()) {
    mainWin.webContents.send('update-status', payload);
  }
}

function setupAutoUpdater() {
  if (!app.isPackaged) return; // Skip update checks during 'npm start'

  autoUpdater.on('checking-for-update', () => {
    sendUpdateStatus({ state: 'checking', text: 'Checking for updates...' });
  });

  autoUpdater.on('update-available', (info) => {
    sendUpdateStatus({
      state: 'available',
      text: `Downloading update v${info.version}...`
    });
  });

  autoUpdater.on('update-not-available', () => {
    sendUpdateStatus({ state: 'none', text: 'You are on the latest version.' });
  });

  autoUpdater.on('download-progress', (progress) => {
    sendUpdateStatus({
      state: 'downloading',
      percent: Math.round(progress.percent),
      text: `Downloading update: ${Math.round(progress.percent)}%`
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    sendUpdateStatus({
      state: 'downloaded',
      version: info.version,
      text: `Vortex v${info.version} is ready to install!`
    });
  });

  autoUpdater.on('error', (err) => {
    sendUpdateStatus({ state: 'error', text: `Update error: ${err.message}` });
  });

  // Check for updates 3 seconds after startup
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch(() => {});
  }, 3000);
}

function createWindow() {
  mainWin = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 850,
    minHeight: 600,
    frame: false,
    backgroundColor: '#09090b',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      webviewTag: true
    }
  });

  const appRoot = app.getAppPath().replace(/\\/g, '/');

  const viewData = {
    appName: 'Vortex Browser',
    appVersion: app.getVersion(),
    defaultHome: 'https://www.google.com',
    baseDir: appRoot,
    menuItems: [
      { id: 'menu-new-tab', label: 'New Tab', shortcut: 'Ctrl+T', icon: '＋' },
      { id: 'menu-new-win', label: 'New Window', shortcut: 'Ctrl+N', icon: '❐' },
      { divider: true },
      { id: 'menu-bookmarks', label: 'Bookmarks', shortcut: 'Ctrl+B', icon: '★' },
      { id: 'menu-history', label: 'History', shortcut: 'Ctrl+H', icon: '🕒' },
      { id: 'menu-downloads', label: 'Downloads', shortcut: 'Ctrl+J', icon: '↓' },
      { divider: true },
      { id: 'menu-devtools', label: 'Developer Tools', shortcut: 'F12', icon: '{ }' },
      { id: 'menu-check-update', label: 'Check for Updates', shortcut: `v${app.getVersion()}`, icon: '↻' },
      { id: 'menu-settings', label: 'Settings', shortcut: 'Ctrl+,', icon: '⚙' },
      { divider: true },
      { id: 'menu-exit', label: 'Exit', shortcut: 'Alt+F4', icon: '✕' }
    ]
  };

  const templatePath = path.join(app.getAppPath(), 'views', 'index.ejs');
  const compiledPath = path.join(app.getPath('userData'), 'compiled-index.html');

  ejs.renderFile(templatePath, viewData, (err, html) => {
    if (err) {
      console.error('EJS Render Error:', err);
      return;
    }
    fs.writeFileSync(compiledPath, html, 'utf-8');
    mainWin.loadFile(compiledPath);
  });

  session.defaultSession.on('will-download', (event, item) => {
    if (!mainWin.isDestroyed()) {
      mainWin.webContents.send('download-started', {
        filename: item.getFilename(),
        url: item.getURL()
      });
    }
  });

  mainWin.on('closed', () => {
    devToolsViews.delete(mainWin.id);
  });
}

// IPC: Manual update check & Restart to install
ipcMain.on('check-for-updates', () => {
  if (!app.isPackaged) {
    sendUpdateStatus({ state: 'none', text: 'Updates only run in packaged .exe builds.' });
    return;
  }
  autoUpdater.checkForUpdates().catch(() => {});
});

ipcMain.on('install-update-now', () => {
  autoUpdater.quitAndInstall(false, true);
});

// Intercept F12 / Ctrl+Shift+I even when focus is inside a <webview>
app.on('web-contents-created', (event, contents) => {
  contents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;

    const isF12 = input.key === 'F12';
    const isInspectShortcut = input.control && input.shift && input.key.toLowerCase() === 'i';

    if (isF12 || isInspectShortcut) {
      e.preventDefault();
      const hostWin = BrowserWindow.fromWebContents(contents.hostWebContents || contents);
      if (hostWin && !hostWin.isDestroyed()) {
        hostWin.webContents.send('toggle-devtools-shortcut');
      }
    }
  });
});

// Docked DevTools WebContentsView
ipcMain.on('open-docked-devtools', (event, { targetId, bounds }) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const targetWc = webContents.fromId(targetId);
  if (!win || !targetWc) return;

  const existing = devToolsViews.get(win.id);
  if (existing) {
    if (existing.targetId && existing.targetId !== targetId) {
      const oldWc = webContents.fromId(existing.targetId);
      if (oldWc && !oldWc.isDestroyed() && oldWc.isDevToolsOpened()) {
        oldWc.closeDevTools();
      }
    }
    try {
      win.contentView.removeChildView(existing.view);
      existing.view.webContents.close();
    } catch (_) {}
    devToolsViews.delete(win.id);
  }

  const view = new WebContentsView();
  win.contentView.addChildView(view);
  view.setBounds({
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.max(1, Math.round(bounds.width)),
    height: Math.max(1, Math.round(bounds.height))
  });

  devToolsViews.set(win.id, { view, targetId });
  targetWc.setDevToolsWebContents(view.webContents);
  targetWc.openDevTools({ mode: 'detach' });
});

ipcMain.on('resize-docked-devtools', (event, bounds) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  const existing = devToolsViews.get(win.id);
  if (existing) {
    existing.view.setBounds({
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height))
    });
  }
});

ipcMain.on('close-docked-devtools', (event, targetId) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  const existing = devToolsViews.get(win.id);
  const idToClose = targetId || existing?.targetId;

  if (idToClose) {
    const targetWc = webContents.fromId(idToClose);
    if (targetWc && !targetWc.isDestroyed() && targetWc.isDevToolsOpened()) {
      targetWc.closeDevTools();
    }
  }

  if (existing) {
    try {
      win.contentView.removeChildView(existing.view);
      existing.view.webContents.close();
    } catch (_) {}
    devToolsViews.delete(win.id);
  }
});

// Live Google Autocomplete Suggestions
ipcMain.handle('fetch-suggestions', async (event, query) => {
  if (!query || !query.trim()) return [];
  const url = `https://suggestqueries.google.com/complete/search?client=firefox&q=${encodeURIComponent(query.trim())}`;

  return new Promise((resolve) => {
    https.get(url, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve(Array.isArray(parsed[1]) ? parsed[1].slice(0, 6) : []);
        } catch {
          resolve([]);
        }
      });
    }).on('error', () => resolve([]));
  });
});

// Window Controls
ipcMain.on('window-control', (event, action) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  if (action === 'minimize') win.minimize();
  if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize();
  if (action === 'close') win.close();
});

ipcMain.on('new-window', () => {
  createWindow();
});

ipcMain.on('quit-app', () => {
  app.quit();
});

app.whenReady().then(() => {
  createWindow();
  setupAutoUpdater();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});