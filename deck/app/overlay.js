'use strict';

// 字幕叠加层：三路独立（电台/本地人/音乐/警用），每路独立前缀色、正文色、字号、背景
const CHANNELS = {
  radio:  { el: 'radio',  label: '电台', ttl: 6000 },
  music:  { el: 'music',  label: '音乐', ttl: 6000 },
  npc:    { el: 'npc',    label: '本地人', ttl: 6000 },
  police: { el: 'police', label: '警察无线电', ttl: 10000 },
};

const DEFAULT_STYLE = {
  radio:  { prefix: '#9ED6FF', text: '#FFFFFF', size: 1.0, prefixText: '电台：' },
  music:  { prefix: '#9ED6FF', text: '#FFFFFF', size: 1.0, prefixText: '' },
  npc:    { prefix: '#FFB8D6', text: '#FFFFFF', size: 0.62, prefixText: '本地人：' },
  police: { prefix: '#FFE59A', text: '#FFD24D', size: 0.52, prefixText: '警察无线电：' },
};

let cfg = {
  enabled: true, x: 0.5, y: 0.82, scale: 1.0, fontSize: 48, locked: false,
  channels: JSON.parse(JSON.stringify(DEFAULT_STYLE)),
};

const timers = {};

function hexToRgba(hex, alpha) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return `rgba(0,0,0,${alpha})`;
  const v = parseInt(m[1], 16);
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${alpha})`;
}

function applyChannel(name) {
  const meta = CHANNELS[name];
  const style = { ...DEFAULT_STYLE[name], ...(cfg.channels?.[name] || {}) };
  const el = document.getElementById(meta.el);
  if (!el) return;
  el.style.fontSize = `${cfg.fontSize * (style.size ?? 1) * cfg.scale}px`;
  el.style.color = style.text;
  el.style.background = 'transparent';
  const prefix = el.querySelector('.prefix');
  const body = el.querySelector('.body');
  prefix.style.color = style.prefix;
  body.style.color = style.text;
  el.dataset.prefixText = style.prefixText || '';
}

function applyAll() {
  const block = document.getElementById('block');
  block.style.left = `${cfg.x * 100}%`;
  block.style.top = `${cfg.y * 100}%`;
  for (const name of Object.keys(CHANNELS)) applyChannel(name);
  document.body.classList.toggle('unlocked', !cfg.locked);
}

function show(name, text) {
  const meta = CHANNELS[name];
  if (!meta) return;
  const el = document.getElementById(meta.el);
  if (!el) return;
  if (!cfg.enabled) { el.classList.remove('show'); return; }
  el.querySelector('.prefix').textContent = el.dataset.prefixText || '';
  el.querySelector('.body').textContent = text;
  el.classList.add('show');
  clearTimeout(timers[name]);
  timers[name] = setTimeout(() => el.classList.remove('show'), meta.ttl);
}

function onSubtitle(ev) {
  const lib = Number(ev.lib);
  const name = lib === 3 ? 'police' : lib === 2 ? 'npc' : lib === 1 ? 'music' : 'radio';
  show(name, String(ev.text || ''));
}

// 拖动
let dragging = false;
let dragStart = null;
const block = document.getElementById('block');

block.addEventListener('pointerdown', (e) => {
  if (cfg.locked) return;
  dragging = true;
  dragStart = { x: e.clientX, y: e.clientY, ox: cfg.x, oy: cfg.y };
  block.classList.add('dragging');
  block.setPointerCapture(e.pointerId);
});

block.addEventListener('pointermove', (e) => {
  if (!dragging || !dragStart) return;
  const dx = (e.clientX - dragStart.x) / window.innerWidth;
  const dy = (e.clientY - dragStart.y) / window.innerHeight;
  cfg.x = Math.min(0.98, Math.max(0.02, dragStart.ox + dx));
  cfg.y = Math.min(0.98, Math.max(0.02, dragStart.oy + dy));
  applyAll();
});

block.addEventListener('pointerup', (e) => {
  if (!dragging) return;
  dragging = false;
  block.classList.remove('dragging');
  try { block.releasePointerCapture(e.pointerId); } catch {}
  window.api?.setOverlayPosition?.({ x: cfg.x, y: cfg.y, scale: cfg.scale });
});

block.addEventListener('wheel', (e) => {
  if (cfg.locked) return;
  e.preventDefault();
  cfg.scale = Math.min(2.5, Math.max(0.5, cfg.scale + (e.deltaY > 0 ? -0.06 : 0.06)));
  applyAll();
  window.api?.setOverlayPosition?.({ scale: cfg.scale });
}, { passive: false });

window.api?.onOverlayConfig?.((c) => {
  cfg = { ...cfg, ...c };
  applyAll();
});

applyAll();
