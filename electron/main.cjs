'use strict';

const { app, BrowserWindow, Menu, session, shell } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

// Allow real-time AudioWorklet playback immediately on first key/pad hit without gesture warnings
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let mainWindow = null;
let localServer = null;
let serverUrl = null;

/**
 * Serve the bundled single-file synth over an ephemeral 127.0.0.1 loopback server so Chromium
 * always treats the app as a secure context (enabling Web MIDI, AudioWorklet Blob URLs, and
 * persistent localStorage for custom Alesis VI49 MIDI Learn mappings across restarts).
 */
function startLoopbackServer() {
  return new Promise((resolve, reject) => {
    const htmlPath = path.join(__dirname, 'app', 'index.html');
    const htmlBuffer = fs.readFileSync(htmlPath);

    const server = http.createServer((req, res) => {
      if (req.url === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
      });
      res.end(htmlBuffer);
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      localServer = server;
      serverUrl = `http://127.0.0.1:${addr.port}/`;
      resolve(serverUrl);
    });
  });
}

function configureMidiPermissions() {
  const ses = session.defaultSession;

  // Automatically grant Web MIDI & SysEx permissions (zero popups for Alesis VI49!)
  ses.setPermissionCheckHandler((_webContents, permission) => {
    if (permission === 'midi' || permission === 'midiSysex') {
      return true;
    }
    return false;
  });

  ses.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (permission === 'midi' || permission === 'midiSysex') {
      callback(true);
      return;
    }
    callback(false);
  });
}

function runInSynth(js) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.executeJavaScript(js).catch(() => {});
  }
}

function buildAppMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about', label: 'About VERDANT Φ-1' },
              { type: 'separator' },
              { role: 'hide', label: 'Hide VERDANT Φ-1' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit', label: 'Quit VERDANT Φ-1' },
            ],
          },
        ]
      : []),
    {
      label: 'Synth',
      submenu: [
        {
          label: 'Power On Audio',
          accelerator: 'CmdOrCtrl+P',
          click: () => runInSynth(`document.getElementById('btn-init-audio')?.click();`),
        },
        {
          label: 'Play / Stop Seed Phrase',
          accelerator: 'CmdOrCtrl+Enter',
          click: () => runInSynth(`document.getElementById('btn-seq-play')?.click();`),
        },
        { type: 'separator' },
        {
          label: 'Previous Preset',
          accelerator: 'CmdOrCtrl+[',
          click: () => runInSynth(`document.getElementById('btn-prev-preset')?.click();`),
        },
        {
          label: 'Next Preset',
          accelerator: 'CmdOrCtrl+]',
          click: () => runInSynth(`document.getElementById('btn-next-preset')?.click();`),
        },
        {
          label: 'Cross-Pollinate Patch',
          accelerator: 'CmdOrCtrl+Shift+K',
          click: () => runInSynth(`document.getElementById('btn-pollinate')?.click();`),
        },
        {
          label: 'Toggle Freeze Cloud',
          accelerator: 'CmdOrCtrl+Shift+F',
          click: () => runInSynth(`document.getElementById('btn-freeze')?.click();`),
        },
        { type: 'separator' },
        {
          label: 'Panic (All Notes Off)',
          accelerator: 'CmdOrCtrl+.',
          click: () => runInSynth(`document.getElementById('btn-panic')?.click();`),
        },
      ],
    },
    {
      label: 'MIDI',
      submenu: [
        {
          label: 'Toggle Alesis VI49 Deck',
          accelerator: 'CmdOrCtrl+M',
          click: () => runInSynth(`document.getElementById('btn-vi49-toggle')?.click();`),
        },
        {
          label: 'Toggle Knob Bank A / B',
          accelerator: 'CmdOrCtrl+B',
          click: () => runInSynth(`document.getElementById('btn-vi49-bank')?.click();`),
        },
        {
          label: 'Toggle MIDI Learn Mode',
          accelerator: 'CmdOrCtrl+L',
          click: () => runInSynth(`document.getElementById('btn-vi49-learn')?.click();`),
        },
        { type: 'separator' },
        {
          label: 'Reset Learned CCs to VI49 Defaults',
          click: () => runInSynth(`document.getElementById('btn-vi49-reset')?.click();`),
        },
        {
          label: 'Reload App / Rescan MIDI Devices',
          accelerator: 'CmdOrCtrl+R',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.reload();
            }
          },
        },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Toggle Sunlit / Greenhouse Dusk Theme',
          accelerator: 'CmdOrCtrl+Shift+D',
          click: () => runInSynth(`document.getElementById('btn-theme')?.click();`),
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac ? [{ type: 'separator' }, { role: 'front' }] : [{ role: 'close' }]),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  const isMac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    width: 1420,
    height: 920,
    minWidth: 960,
    minHeight: 660,
    title: 'VERDANT Φ-1',
    backgroundColor: '#eee7d8',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: isMac ? { x: 14, y: 12 } : undefined,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false, // Keep audio + sequencer rock-solid when unfocused
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.webContents.on('did-finish-load', () => {
    if (isMac) {
      mainWindow.webContents
        .executeJavaScript(`document.documentElement.classList.add('is-mac-app');`)
        .catch(() => {});
    }
  });

  // Open any external links safely in default browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://') || url.startsWith('http://')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadURL(serverUrl);
}

app.whenReady().then(async () => {
  app.setName('VERDANT Φ-1');
  configureMidiPermissions();
  buildAppMenu();
  await startLoopbackServer();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('will-quit', () => {
  if (localServer) {
    try {
      localServer.close();
    } catch (_) {}
    localServer = null;
  }
});
