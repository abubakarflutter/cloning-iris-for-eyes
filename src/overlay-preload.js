// Preload for the overlay window — receives color updates from the main process
// and applies them directly to the DOM without needing contextBridge.
const { ipcRenderer } = require('electron')

ipcRenderer.on('overlay-set-color', (_, color) => {
  document.documentElement.style.backgroundColor = color
  document.body.style.backgroundColor = color
})
