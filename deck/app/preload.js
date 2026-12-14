'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (cfg) => ipcRenderer.invoke('config:set', cfg),
  listSources: () => ipcRenderer.invoke('sources:list'),
  detectRunnable: () => ipcRenderer.invoke('detect:runnable'),
  start: (cfg) => ipcRenderer.invoke('recognition:start', cfg),
  stop: () => ipcRenderer.invoke('recognition:stop'),
  updateOverlay: (cfg) => ipcRenderer.invoke('overlay:update', cfg),
  toggleOverlay: (visible) => ipcRenderer.invoke('overlay:toggle', visible),
  setOverlayPosition: (patch) => ipcRenderer.invoke('overlay:position', patch),
  unlockForEdit: (sec) => ipcRenderer.invoke('overlay:unlockForEdit', sec),
  onOverlayRelocked: (cb) => ipcRenderer.on('overlay:relocked', () => cb()),
  policeImport: (mode) => ipcRenderer.invoke('police:import', mode),
  policeStatus: () => ipcRenderer.invoke('police:status'),
  onInstallProgress: (cb) => ipcRenderer.on('install:progress', (_e, p) => cb(p)),
  onEnvReady: (cb) => ipcRenderer.on('env:ready', () => cb()),
  onSubtitle: (cb) => ipcRenderer.on('subtitle', (_e, ev) => cb(ev)),
  onLog: (cb) => ipcRenderer.on('log', (_e, text) => cb(text)),
  onState: (cb) => ipcRenderer.on('state', (_e, st) => cb(st)),
  onOverlayConfig: (cb) => ipcRenderer.on('overlay:config', (_e, cfg) => cb(cfg)),
});
