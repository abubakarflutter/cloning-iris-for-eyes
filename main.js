const {
  app, BrowserWindow, Tray, Menu,
  ipcMain, screen, Notification, nativeImage
} = require('electron')
const path = require('path')
const fs = require('fs')
const zlib = require('zlib')

// ─── Settings ────────────────────────────────────────────────────────────────

const DEFAULT_SETTINGS = {
  overlayEnabled: false,
  overlayIntensity: 30,   // 0–100
  workDuration: 20,       // minutes
  breakDuration: 20       // seconds
}

let settingsPath
let settings = { ...DEFAULT_SETTINGS }

function loadSettings () {
  try {
    const raw = fs.readFileSync(settingsPath, 'utf8')
    settings = { ...DEFAULT_SETTINGS, ...JSON.parse(raw) }
  } catch {
    settings = { ...DEFAULT_SETTINGS }
  }
}

function persistSettings () {
  try { fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2)) } catch {}
}

// ─── PNG icon generator (no dependencies) ────────────────────────────────────

function buildOrangeIconBuffer () {
  const SIZE = 32
  const R = 255, G = 107, B = 53

  // CRC32 table
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  function crc32 (buf) {
    let crc = 0xFFFFFFFF
    for (const byte of buf) crc = table[(crc ^ byte) & 0xFF] ^ (crc >>> 8)
    return (crc ^ 0xFFFFFFFF) >>> 0
  }
  function chunk (type, data) {
    const typeBytes = Buffer.from(type, 'ascii')
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32BE(data.length, 0)
    const crcBuf = Buffer.alloc(4)
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0)
    return Buffer.concat([lenBuf, typeBytes, data, crcBuf])
  }

  // IHDR — 32×32, 8-bit RGB
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(SIZE, 0)
  ihdr.writeUInt32BE(SIZE, 4)
  ihdr[8] = 8; ihdr[9] = 2

  // Raw pixel rows: [filter_byte=0] + SIZE×3 bytes
  const raw = Buffer.alloc(SIZE * (1 + SIZE * 3))
  for (let y = 0; y < SIZE; y++) {
    const row = y * (1 + SIZE * 3)
    raw[row] = 0
    for (let x = 0; x < SIZE; x++) {
      const p = row + 1 + x * 3
      raw[p] = R; raw[p + 1] = G; raw[p + 2] = B
    }
  }

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

// ─── Window references ───────────────────────────────────────────────────────

let mainWindow = null
let overlayWindow = null
let overlayReady = false   // true once overlay page has fully loaded
let tray = null
let isQuitting = false

// ─── Main window ─────────────────────────────────────────────────────────────

function getIconPath () {
  const p = path.join(__dirname, 'assets', 'icon.ico')
  return fs.existsSync(p) ? p : null
}

function createMainWindow () {
  const iconPath = getIconPath()
  mainWindow = new BrowserWindow({
    width: 420,
    height: 640,
    resizable: false,
    title: 'Iris Eye Care',
    backgroundColor: '#0f0f23',
    ...(iconPath ? { icon: iconPath } : {}),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    }
  })
  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'))
  mainWindow.setMenuBarVisibility(false)

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault()
      mainWindow.hide()
    }
  })
}

// ─── Overlay window ───────────────────────────────────────────────────────────

function createOverlayWindow () {
  const { bounds } = screen.getPrimaryDisplay()
  overlayWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    transparent: true,
    backgroundColor: '#00000000',  // fully transparent base; color comes from HTML
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'src', 'overlay-preload.js')
    }
  })
  overlayWindow.setIgnoreMouseEvents(true)
  overlayWindow.setAlwaysOnTop(true, 'screen-saver')

  // Only show/colour AFTER the page has fully loaded — calling before causes
  // executeJavaScript / webContents.send to silently fail on Windows.
  overlayWindow.webContents.on('did-finish-load', () => {
    overlayReady = true
    if (settings.overlayEnabled) {
      overlayWindow.showInactive()
      applyOverlayIntensity(settings.overlayIntensity)
    }
  })

  overlayWindow.loadFile(path.join(__dirname, 'src', 'overlay.html'))
}

function applyOverlayIntensity (intensity) {
  if (!overlayReady || !overlayWindow || overlayWindow.isDestroyed()) return
  // 0–100 maps to alpha 0–0.55
  const alpha = ((intensity / 100) * 0.55).toFixed(3)
  // Use IPC send (more reliable than executeJavaScript for cross-window updates)
  overlayWindow.webContents.send('overlay-set-color', `rgba(255,100,30,${alpha})`)
}

function toggleOverlay (enabled) {
  settings.overlayEnabled = enabled
  persistSettings()
  if (enabled) {
    // If overlay hasn't loaded yet, did-finish-load will handle the show
    if (overlayReady) {
      overlayWindow.showInactive()
      applyOverlayIntensity(settings.overlayIntensity)
    }
  } else {
    overlayWindow.hide()
  }
  rebuildTrayMenu()
}

// ─── Timer ────────────────────────────────────────────────────────────────────

const timer = {
  state: 'idle',   // 'idle' | 'working' | 'break'
  remaining: 0,    // seconds left in current phase
  handle: null
}

function broadcast (channel, data) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, data)
  }
}

function startTimer () {
  if (timer.handle) clearInterval(timer.handle)
  timer.state = 'working'
  timer.remaining = settings.workDuration * 60
  rebuildTrayMenu()
  broadcast('timer-tick', { state: timer.state, remaining: timer.remaining })

  timer.handle = setInterval(() => {
    timer.remaining--
    broadcast('timer-tick', { state: timer.state, remaining: timer.remaining })

    if (timer.remaining > 0) return

    if (timer.state === 'working') {
      timer.state = 'break'
      timer.remaining = settings.breakDuration
      broadcast('break-start', {})
      new Notification({
        title: '👁 Time for a Break!',
        body: `Look at something 20 ft away for ${settings.breakDuration} seconds.`
      }).show()
    } else {
      timer.state = 'working'
      timer.remaining = settings.workDuration * 60
      broadcast('break-end', {})
      new Notification({
        title: '✅ Break Over!',
        body: 'Great job resting your eyes. Back to work!'
      }).show()
    }
    rebuildTrayMenu()
  }, 1000)
}

function stopTimer () {
  if (timer.handle) { clearInterval(timer.handle); timer.handle = null }
  timer.state = 'idle'
  timer.remaining = 0
  broadcast('timer-tick', { state: 'idle', remaining: 0 })
  rebuildTrayMenu()
}

// ─── System tray ──────────────────────────────────────────────────────────────

function rebuildTrayMenu () {
  if (!tray) return
  const overlayLabel = settings.overlayEnabled
    ? '☀  Disable Blue Light Filter'
    : '🌙 Enable Blue Light Filter'
  const timerLabel = timer.state === 'idle' ? '▶  Start Timer' : '■  Stop Timer'

  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Iris Eye Care', enabled: false },
    { type: 'separator' },
    { label: overlayLabel, click: () => {
      toggleOverlay(!settings.overlayEnabled)
      broadcast('settings-updated', settings)
    }},
    { label: timerLabel, click: () => {
      if (timer.state === 'idle') startTimer()
      else stopTimer()
    }},
    { type: 'separator' },
    { label: 'Show Window', click: () => mainWindow?.show() },
    { type: 'separator' },
    { label: 'Quit', click: () => { isQuitting = true; app.quit() } }
  ]))
}

function createTray () {
  const icoPath = getIconPath()
  const icon = icoPath
    ? nativeImage.createFromPath(icoPath)
    : nativeImage.createFromBuffer(buildOrangeIconBuffer(), { scaleFactor: 1 })
  tray = new Tray(icon)
  tray.setToolTip('Iris Eye Care')
  tray.on('click', () => {
    mainWindow?.isVisible() ? mainWindow.hide() : mainWindow?.show()
  })
  rebuildTrayMenu()
}

// ─── IPC handlers ─────────────────────────────────────────────────────────────

function setupIPC () {
  ipcMain.handle('get-settings', () => settings)

  ipcMain.handle('save-settings', (_, patch) => {
    settings = { ...settings, ...patch }
    persistSettings()
    return settings
  })

  ipcMain.handle('toggle-overlay', (_, enabled) => {
    toggleOverlay(enabled)
    return settings
  })

  ipcMain.handle('set-intensity', (_, intensity) => {
    settings.overlayIntensity = intensity
    persistSettings()
    applyOverlayIntensity(intensity)
  })

  ipcMain.handle('start-timer', (_, { workDuration, breakDuration }) => {
    settings.workDuration = workDuration
    settings.breakDuration = breakDuration
    persistSettings()
    startTimer()
  })

  ipcMain.handle('stop-timer', () => stopTimer())

  ipcMain.handle('get-timer-state', () => ({
    state: timer.state,
    remaining: timer.remaining
  }))
}

// ─── App lifecycle ────────────────────────────────────────────────────────────

app.whenReady().then(() => {
  app.setAppUserModelId('com.iris.eyecare')
  settingsPath = path.join(app.getPath('userData'), 'settings.json')
  loadSettings()
  createMainWindow()
  createOverlayWindow()
  createTray()
  setupIPC()
})

app.on('window-all-closed', () => { /* stay alive in tray */ })

app.on('before-quit', () => stopTimer())
