'use strict';

const VOICES = [
  { id: 'chaowen', label: '超文（男声）' },
  { id: 'huayan', label: '花颜（女声）' },
  { id: 'xiao_ya', label: '小雅（女声）' },
];

const $ = (id) => document.getElementById(id);

const CHANNEL_META = [
  { key: 'radio',  label: '电台' },
  { key: 'npc',    label: '本地人' },
  { key: 'police', label: '警察无线电' },
];
let cfg = null;

function fillVoices(select, value) {
  select.innerHTML = '';
  for (const v of VOICES) {
    const opt = document.createElement('option');
    opt.value = v.id;
    opt.textContent = v.label;
    if (v.id === value) opt.selected = true;
    select.appendChild(opt);
  }
}

function buildChannelControls() {
  const wrap = $('channels');
  wrap.innerHTML = '';
  for (const meta of CHANNEL_META) {
    const row = document.createElement('div');
    row.className = 'chrow';
    row.innerHTML = `
      <span class="cname">${meta.label}</span>
      <label class="clabel">前缀<input type="color" data-key="${meta.key}" data-field="prefix"></label>
      <label class="clabel">正文<input type="color" data-key="${meta.key}" data-field="text"></label>
      <label class="clabel">字号<input type="range" min="0.3" max="1.6" step="0.02" data-key="${meta.key}" data-field="size"><em data-val="${meta.key}"></em></label>
    `;
    wrap.appendChild(row);
  }
  for (const input of wrap.querySelectorAll('input')) {
    input.addEventListener('input', () => {
      const c = readUi();
      window.api.updateOverlay(c.overlay);
    });
  }
}

function applyToUi(c) {
  $('overlayEnabled').checked = !!c.overlay.enabled;
  $('overlayLocked').checked = !!c.overlay.locked;
  $('fontSize').value = c.overlay.fontSize;
  $('fontSizeVal').textContent = c.overlay.fontSize;
  $('scale').value = c.overlay.scale;
  $('scaleVal').textContent = Number(c.overlay.scale).toFixed(2);

  const chans = c.overlay.channels || {};
  for (const meta of CHANNEL_META) {
    const st = chans[meta.key] || {};
    const pre = document.querySelector(`input[data-key="${meta.key}"][data-field="prefix"]`);
    const txt = document.querySelector(`input[data-key="${meta.key}"][data-field="text"]`);
    const sz = document.querySelector(`input[data-key="${meta.key}"][data-field="size"]`);
    if (pre) pre.value = st.prefix || '#FFFFFF';
    if (txt) txt.value = st.text || '#FFFFFF';
    if (sz) sz.value = st.size ?? 1;
    const em = document.querySelector(`em[data-val="${meta.key}"]`);
    if (em) em.textContent = Number(st.size ?? 1).toFixed(2);
  }

  $('ttsEnabled').checked = !!c.tts.enabled;
  fillVoices($('ttsPolice'), c.tts.police);
  fillVoices($('ttsNpc'), c.tts.npc);
  fillVoices($('ttsRadio'), c.tts.radio);
  $('ttsSpeed').value = c.tts.speed;
  $('ttsSpeedVal').textContent = Number(c.tts.speed).toFixed(2);
}

function readUi() {
  cfg.overlay.enabled = $('overlayEnabled').checked;
  cfg.overlay.locked = $('overlayLocked').checked;
  cfg.overlay.fontSize = Number($('fontSize').value);
  cfg.overlay.scale = Number($('scale').value);
  cfg.overlay.channels = cfg.overlay.channels || {};
  for (const meta of CHANNEL_META) {
    const pre = document.querySelector(`input[data-key="${meta.key}"][data-field="prefix"]`);
    const txt = document.querySelector(`input[data-key="${meta.key}"][data-field="text"]`);
    const sz = document.querySelector(`input[data-key="${meta.key}"][data-field="size"]`);
    cfg.overlay.channels[meta.key] = {
      ...(cfg.overlay.channels[meta.key] || {}),
      prefix: pre ? pre.value : '#FFFFFF',
      text: txt ? txt.value : '#FFFFFF',
      size: sz ? Number(sz.value) : 1,
    };
  }

  cfg.tts.enabled = $('ttsEnabled').checked;
  cfg.tts.police = $('ttsPolice').value;
  cfg.tts.npc = $('ttsNpc').value;
  cfg.tts.radio = $('ttsRadio').value;
  cfg.tts.speed = Number($('ttsSpeed').value);
  return cfg;
}

async function refreshSources() {
  const sources = await window.api.listSources();
  const sel = $('device');
  const current = cfg?.audioDevice || '';
  sel.innerHTML = '';
  for (const s of sources) {
    const opt = document.createElement('option');
    opt.value = s.name;
    opt.textContent = `${s.name}${s.state === 'RUNNING' ? ' （正在播放）' : ''}`;
    if (s.name === current) opt.selected = true;
    sel.appendChild(opt);
  }
  if (sources.length && !current) {
    const running = sources.find((s) => s.state === 'RUNNING');
    sel.value = (running || sources[0]).name;
  }
  if (!sources.length) {
    const opt = document.createElement('option');
    opt.textContent = '未找到 monitor 音频源';
    opt.value = '';
    sel.appendChild(opt);
  }
}

async function boot() {
  cfg = await window.api.getConfig();
  buildChannelControls();
  applyToUi(cfg);
  await refreshSources();

  await refreshEnv();
}

window.api.onSubtitle((ev) => {
  const name = ev.lib === 2 ? '本地人' : (ev.lib === 1 ? '音乐' : '电台');
  $('current').textContent = `${name}：${ev.text}`;
});

window.api.onLog((text) => {
  const log = $('log');
  log.textContent = (log.textContent + text).slice(-4000);
  log.scrollTop = log.scrollHeight;
});

window.api.onState((st) => {
  $('state').textContent = st.running ? '识别中' : '未运行';
  $('state').classList.toggle('on', !!st.running);
  $('start').disabled = !!st.running;
  $('stop').disabled = !st.running;
});

$('refresh').addEventListener('click', refreshSources);

$('editOverlay')?.addEventListener('click', async () => {
  const res = await window.api.unlockForEdit(30);
  $('current').textContent = res.ok
    ? '字幕已解锁：可拖动位置、滚轮缩放（30 秒后自动锁定）'
    : '叠加层未启用';
});

window.api.onOverlayRelocked?.(() => {
  $('current').textContent = '字幕已锁定（点击穿透）';
});

for (const id of ['fontSize', 'scale', 'ttsSpeed']) {
  $(id).addEventListener('input', () => {
    $(`${id}Val`).textContent = id === 'fontSize'
      ? $('fontSize').value
      : Number($(id).value).toFixed(2);
    const c = readUi();
    window.api.updateOverlay(c.overlay);
  });
}

for (const id of ['overlayEnabled', 'overlayLocked']) {
  $(id).addEventListener('change', () => {
    const c = readUi();
    window.api.toggleOverlay(c.overlay.enabled);
    window.api.updateOverlay(c.overlay);
  });
}

for (const btn of document.querySelectorAll('.preview')) {
  btn.addEventListener('click', () => {
    const ch = btn.dataset.ch;
    const voice = $('tts' + ch[0].toUpperCase() + ch.slice(1)).value;
    $('current').textContent = `试听：${voice}（${ch}）`;
    // 试听通过 TTS 脚本的同款流程，交给主进程后续扩展；这里先提示
  });
}

$('start').addEventListener('click', async () => {
  const c = readUi();
  c.audioDevice = $('device').value;
  const res = await window.api.start(c);
  if (!res.ok) {
    $('current').textContent = `启动失败：${res.error}`;
    $('current').classList.add('warn');
  }
  window.api.toggleOverlay(c.overlay.enabled);
  window.api.updateOverlay(c.overlay);
});

$('stop').addEventListener('click', () => window.api.stop());

$('save').addEventListener('click', async () => {
  const c = readUi();
  c.audioDevice = $('device').value;
  await window.api.setConfig(c);
  await window.api.updateOverlay(c.overlay);
  $('current').textContent = '设置已保存';
});

async function refreshPolice() {
  const st = await window.api.policeStatus();
  $('policeStatus').textContent = st.installed ? `已安装：${st.path}` : '未安装';
}

async function importPolice(mode) {
  $('policeStatus').textContent = '导入中…（大文件需要几分钟，请勿关闭）';
  $('policeImportZip').disabled = true;
  $('policeImportDir').disabled = true;
  const res = await window.api.policeImport(mode);
  $('policeImportZip').disabled = false;
  $('policeImportDir').disabled = false;
  if (res.cancelled) { await refreshPolice(); return; }
  $('policeStatus').textContent = res.ok ? `导入成功：${res.path}` : `导入失败：${res.error}`;
  await refreshPolice();
}

$('policeImportZip').addEventListener('click', () => importPolice('zip'));
$('policeImportDir').addEventListener('click', () => importPolice('dir'));

window.api.onInstallProgress((p) => {
  const tip = p.status === 'done' ? '完成' : '处理中';
  $('env').innerHTML = `<span class="hint">正在准备 ${p.label}：${tip}…</span>`;
});

async function refreshEnv() {
  const env = await window.api.detectRunnable();
  const missing = [];
  if (!env.recognize) missing.push('识别程序');
  if (!env.packs) missing.push('字幕包');
  if (!env.tts) missing.push('语音包');
  $('env').innerHTML = missing.length
    ? `<span class="warn">缺少：${missing.join('、')}（${env.root}）</span>`
    : '环境就绪';
}

window.api.onEnvReady(async () => {
  await refreshEnv();
  await refreshPolice();
});

boot().then(refreshPolice);
