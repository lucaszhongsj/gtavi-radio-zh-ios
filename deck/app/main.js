'use strict';

const { app, BrowserWindow, ipcMain, screen, dialog } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(os.homedir(), 'ps5-sub');
const CONFIG_PATH = path.join(ROOT, 'app-config.json');
const PACKS_DIR = path.join(ROOT, 'packs');
const RECOGNIZE_BIN = path.join(ROOT, 'recognize');
const TTS_SCRIPT = path.join(ROOT, 'tts', 'tts.py');
const TTS_CONFIG = path.join(ROOT, 'tts', 'config.toml');

const DEFAULT_CONFIG = {
  audioDevice: '',
  overlay: {
    enabled: true, x: 0.5, y: 0.82, scale: 1.0, fontSize: 48, locked: true,
    channels: {
      radio:  { prefix: '#9ED6FF', text: '#FFFFFF', size: 1.0,  prefixText: '电台：' },
      music:  { prefix: '#9ED6FF', text: '#FFFFFF', size: 1.0,  prefixText: '' },
      npc:    { prefix: '#FFB8D6', text: '#FFFFFF', size: 0.62, prefixText: '本地人：' },
      police: { prefix: '#FFE59A', text: '#FFD24D', size: 0.52, prefixText: '警察无线电：' },
    },
  },
  tts: { enabled: true, police: 'chaowen', npc: 'huayan', radio: 'xiao_ya', speed: 1.0 },
  recognition: { silenceDb: -65, minVotes: 9, margin: 1.55 }
};

let mainWindow = null;
let overlayWindow = null;
let recognizeProc = null;
let ttsProc = null;

function runCmd(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let err = '';
    p.stderr.on('data', (d) => (err += d.toString()));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err || `${cmd} exited ${code}`))));
  });
}

function bundled(name) {
  return path.join(process.resourcesPath, 'resources', name);
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

// 首次启动：把 AppImage 内置的 recognize / packs / tts 解到 ~/ps5-sub
async function ensureBundledResources(win) {
  fs.mkdirSync(ROOT, { recursive: true });
  const jobs = [
    { src: bundled('recognize'), dest: RECOGNIZE_BIN, kind: 'file', label: '识别程序',
      done: () => fs.existsSync(RECOGNIZE_BIN) },
    { src: bundled('packs'), dest: ROOT, kind: 'dir', label: '字幕包',
      done: () => fs.existsSync(path.join(PACKS_DIR, 'radio', 'fp_index.bin')) },
    { src: bundled('tts'), dest: ROOT, kind: 'dir', label: '语音包',
      done: () => fs.existsSync(path.join(ROOT, 'tts', 'piper', 'piper')) },
  ];
  for (const job of jobs) {
    if (job.done() || !fs.existsSync(job.src)) continue;
    win?.webContents.send('install:progress', { label: job.label, status: 'copying' });
    if (job.kind === 'file') {
      fs.copyFileSync(job.src, job.dest);
      fs.chmodSync(job.dest, 0o755);
    } else {
      copyDir(job.src, job.dest);
    }
    win?.webContents.send('install:progress', { label: job.label, status: 'done' });
  }
  win?.webContents.send('env:ready');
}

function loadConfig() {
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2));
  return cfg;
}

function listMonitorSources() {
  return new Promise((resolve) => {
    const p = spawn('pactl', ['list', 'short', 'sources']);
    let out = '';
    p.stdout.on('data', (d) => (out += d.toString()));
    p.on('close', () => {
      const items = out
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => l.split('\t'))
        .filter((cols) => cols.length >= 2 && cols[1].includes('monitor'))
        .map((cols) => ({ name: cols[1], state: cols[4] || '' }));
      resolve(items);
    });
    p.on('error', () => resolve([]));
  });
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 760,
    height: 720,
    title: 'PS5 字幕朗读',
    backgroundColor: '#101014',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile('index.html');
  mainWindow.on('closed', () => {
    mainWindow = null;
    if (overlayWindow) overlayWindow.close();
  });
}

function createOverlay(cfg) {
  if (overlayWindow) return;
  const display = screen.getPrimaryDisplay();
  const { width, height } = display.workAreaSize;
  overlayWindow = new BrowserWindow({
    x: 0,
    y: 0,
    width,
    height,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    resizable: false,
    focusable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.setIgnoreMouseEvents(cfg.overlay.locked, { forward: true });
  overlayWindow.loadFile('overlay.html');
  overlayWindow.on('closed', () => (overlayWindow = null));
}

function stopChildren() {
  for (const p of [recognizeProc, ttsProc]) {
    if (p && !p.killed) {
      try { p.kill('SIGTERM'); } catch {}
    }
  }
  recognizeProc = null;
  ttsProc = null;
}

function startRecognition(cfg) {
  stopChildren();
  if (!fs.existsSync(RECOGNIZE_BIN)) {
    throw new Error(`找不到识别程序：${RECOGNIZE_BIN}`);
  }
  if (!fs.existsSync(path.join(PACKS_DIR, 'radio', 'fp_index.bin'))) {
    throw new Error(`字幕包未安装：${PACKS_DIR}`);
  }
  if (!cfg.audioDevice) {
    throw new Error('未选择音频源');
  }

  const parec = spawn('parec', [
    '--format=float32le', '--rate=48000', '--channels=2',
    '--latency-msec=20', `--device=${cfg.audioDevice}`,
  ]);

  recognizeProc = spawn(RECOGNIZE_BIN, [
    '--packs', PACKS_DIR,
    '--silence-db', String(cfg.recognition.silenceDb),
    '--min-votes', String(cfg.recognition.minVotes),
    '--margin', String(cfg.recognition.margin),
  ], { stdio: ['pipe', 'pipe', 'pipe'] });

  parec.stdout.pipe(recognizeProc.stdin);

  recognizeProc.stderr.on('data', (d) => {
    mainWindow?.webContents.send('log', d.toString());
  });

  const useTts = cfg.tts.enabled && fs.existsSync(TTS_SCRIPT);
  if (useTts) {
    ttsProc = spawn('python3', [TTS_SCRIPT, '--config', TTS_CONFIG], { stdio: ['pipe', 'inherit', 'inherit'] });
  }

  let buffer = '';
  recognizeProc.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line.startsWith('{')) continue;
      try {
        const ev = JSON.parse(line);
        mainWindow?.webContents.send('subtitle', ev);
        overlayWindow?.webContents.send('subtitle', ev);
        if (ttsProc) ttsProc.stdin.write(line + '\n');
      } catch {}
    }
  });

  recognizeProc.on('close', () => {
    mainWindow?.webContents.send('state', { running: false });
  });
  parec.on('close', stopChildren);

  mainWindow?.webContents.send('state', { running: true });
}

app.whenReady().then(() => {
  createMainWindow();
  createOverlay(loadConfig());
  mainWindow?.webContents.once('did-finish-load', () => {
    ensureBundledResources(mainWindow).catch((e) => console.error('bundle extract failed', e));
  });

  ipcMain.handle('config:get', () => loadConfig());
  ipcMain.handle('config:set', (_e, cfg) => saveConfig(cfg));
  ipcMain.handle('sources:list', () => listMonitorSources());
  ipcMain.handle('detect:runnable', () => ({
    recognize: fs.existsSync(RECOGNIZE_BIN),
    packs: fs.existsSync(path.join(PACKS_DIR, 'radio', 'fp_index.bin')),
    tts: fs.existsSync(TTS_SCRIPT),
    police: fs.existsSync(path.join(PACKS_DIR, 'police', 'fp_index.bin')),
    root: ROOT,
  }));
  ipcMain.handle('recognition:start', (_e, cfg) => {
    try {
      saveConfig(cfg);
      startRecognition(cfg);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  });
  ipcMain.handle('recognition:stop', () => {
    stopChildren();
    return { ok: true };
  });
  ipcMain.handle('overlay:update', (_e, overlayCfg) => {
    if (!overlayWindow) return { ok: false };
    overlayWindow.setIgnoreMouseEvents(!!overlayCfg.locked, { forward: true });
    overlayWindow.webContents.send('overlay:config', overlayCfg);
    return { ok: true };
  });
  ipcMain.handle('police:import', async (event, mode) => {
    const wantDir = mode === 'dir';
    const picked = dialog.showOpenDialogSync({
      title: wantDir ? '选择已解压的 police 目录' : '选择 police_pack.zip',
      properties: [wantDir ? 'openDirectory' : 'openFile'],
    });
    if (!picked || !picked.length) return { ok: false, cancelled: true };
    const src = picked[0];
    const dest = path.join(PACKS_DIR, 'police');
    const send = (msg) => mainWindow?.webContents.send('install:progress', { label: '警用包', status: msg });
    try {
      fs.mkdirSync(dest, { recursive: true });
      if (wantDir) {
        send('copying');
        await runCmd('cp', ['-rf', `${src}/.`, dest]);
      } else {
        send('extracting');
        const tmp = path.join(PACKS_DIR, '_police_tmp');
        fs.rmSync(tmp, { recursive: true, force: true });
        fs.mkdirSync(tmp, { recursive: true });
        await runCmd('bsdtar', ['-xf', src, '-C', tmp]);
        const found = [];
        const walk = (dir, depth) => {
          if (depth > 4) return;
          for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) walk(p, depth + 1);
            else if (e.name === 'fp_index.bin') found.push(dir);
          }
        };
        walk(tmp, 0);
        if (!found.length) throw new Error('压缩包里没找到 fp_index.bin');
        send('copying');
        await runCmd('cp', ['-rf', `${found[0]}/.`, dest]);
        fs.rmSync(tmp, { recursive: true, force: true });
      }
      send('done');
      const ok = fs.existsSync(path.join(dest, 'fp_index.bin'));
      return ok ? { ok: true, path: dest } : { ok: false, error: '导入后缺少 fp_index.bin' };
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  });

  ipcMain.handle('police:status', () => ({
    installed: fs.existsSync(path.join(PACKS_DIR, 'police', 'fp_index.bin')),
    path: path.join(PACKS_DIR, 'police'),
  }));

  ipcMain.handle('overlay:unlockForEdit', (_e, seconds = 30) => {
    if (!overlayWindow) return { ok: false };
    overlayWindow.setIgnoreMouseEvents(false);
    overlayWindow.show();
    clearTimeout(global.__relockTimer);
    global.__relockTimer = setTimeout(() => {
      overlayWindow?.setIgnoreMouseEvents(true, { forward: true });
      mainWindow?.webContents.send('overlay:relocked');
    }, Math.max(5, seconds) * 1000);
    return { ok: true, seconds };
  });

  ipcMain.handle('overlay:position', (_e, patch) => {
    const cfg = loadConfig();
    cfg.overlay = { ...cfg.overlay, ...(patch || {}) };
    saveConfig(cfg);
    overlayWindow?.webContents.send('overlay:config', cfg.overlay);
    mainWindow?.webContents.send('overlay:position', cfg.overlay);
    return { ok: true };
  });
  ipcMain.handle('overlay:toggle', (_e, visible) => {
    if (visible) createOverlay(loadConfig());
    else if (overlayWindow) overlayWindow.hide();
    if (visible && overlayWindow) overlayWindow.show();
    return { ok: true };
  });

  app.on('activate', () => {
    if (!mainWindow) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  stopChildren();
  if (process.platform !== 'darwin') app.quit();
});
