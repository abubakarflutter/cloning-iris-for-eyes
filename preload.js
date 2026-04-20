const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('iris', {
  // Settings
  getSettings:    ()        => ipcRenderer.invoke('get-settings'),
  saveSettings:   (patch)   => ipcRenderer.invoke('save-settings', patch),

  // Blue light filter
  toggleOverlay:  (enabled) => ipcRenderer.invoke('toggle-overlay', enabled),
  setIntensity:   (value)   => ipcRenderer.invoke('set-intensity', value),

  // Timer
  startTimer:     (opts)    => ipcRenderer.invoke('start-timer', opts),
  stopTimer:      ()        => ipcRenderer.invoke('stop-timer'),
  getTimerState:  ()        => ipcRenderer.invoke('get-timer-state'),

  // Events from main → renderer
  onTimerTick:       (cb) => ipcRenderer.on('timer-tick',       (_, d) => cb(d)),
  onBreakStart:      (cb) => ipcRenderer.on('break-start',      (_, d) => cb(d)),
  onBreakEnd:        (cb) => ipcRenderer.on('break-end',        (_, d) => cb(d)),
  onSettingsUpdated: (cb) => ipcRenderer.on('settings-updated', (_, d) => cb(d))
})
