// Exercise the built renderer with and without the real preload, using an isolated profile.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

if (!process.versions.electron) {
  const { spawn } = await import('node:child_process')
  const { default: electron } = await import('electron')
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(electron, [fileURLToPath(import.meta.url)], { env, windowsHide: true, stdio: 'inherit', timeout: 45000 })
  process.exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', code => resolve(code ?? 1))
  })
} else {
  const { app, BrowserWindow, ipcMain, session } = await import('electron')
  app.setPath('userData', fileURLToPath(new URL(`../.cache/desktop-startup/profile-${process.pid}`, import.meta.url)))
  app.disableHardwareAcceleration()
  app.on('window-all-closed', () => {})
  let window
  const timeout = setTimeout(() => { console.error('Desktop startup regression timed out'); window?.destroy(); app.exit(1) }, 40000)
  void app.whenReady().then(async () => {
    try {
      let requests = 0
      session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, callback) => {
        requests++
        callback({ cancel: true })
      })
      ipcMain.handle('window:setMode', () => true)
      ipcMain.handle('window:isMaximized', () => false)
      for (const native of [false, true]) {
        window = new BrowserWindow({ show: false, webPreferences: {
          nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false,
          ...(native ? { preload: fileURLToPath(new URL('../dist-electron/preload.cjs', import.meta.url)) } : {}),
        } })
        await window.loadFile(fileURLToPath(new URL('../dist/index.html', import.meta.url)))
        const selector = native ? '.login-form' : '.desktop-startup-error'
        await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
          const started = Date.now(); const timer = setInterval(() => {
            if (document.querySelector(${JSON.stringify(selector)})) { clearInterval(timer); resolve(true) }
            else if (Date.now() - started > 5000) { clearInterval(timer); reject(new Error('Startup screen missing')) }
          }, 20)
        })`)
        if (!native) {
          assert.equal(await window.webContents.executeJavaScript("document.querySelector('.desktop-startup-error').textContent"), '请使用 ArtTalk 桌面客户端打开')
          assert.equal(await window.webContents.executeJavaScript("!!document.querySelector('.login-form')"), false)
        }
        assert.equal(requests, 0, 'startup must not contact a server before login')
        window.destroy()
      }
      console.log('PASS: standalone renderer is blocked; real desktop preload opens login; no network requests')
      clearTimeout(timeout)
      app.quit()
    } catch (error) {
      console.error(error)
      clearTimeout(timeout)
      window?.destroy()
      app.exit(1)
    }
  })
}
