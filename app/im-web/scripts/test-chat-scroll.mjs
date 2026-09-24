// One-shot production Chat.vue checks in real, hidden Electron windows. No live backend or dev server.
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
const output = fileURLToPath(new URL('../node_modules/.cache/chat-scroll/', import.meta.url))

if (!process.versions.electron) {
  const { build } = await import('vite')
  const { default: vue } = await import('@vitejs/plugin-vue')
  const { spawn } = await import('node:child_process')
  const { default: electron } = await import('electron')
  await build({ configFile: false, root: fileURLToPath(new URL('./scroll-fixture', import.meta.url)),
    base: './', plugins: [vue()], publicDir: false, build: { outDir: output, emptyOutDir: true, target: 'esnext' } })
  await mkdir(output, { recursive: true })
  const profile = await mkdtemp(`${output}profile-`)
  const env = { ...process.env, CHAT_SCROLL_PROFILE: profile }
  delete env.ELECTRON_RUN_AS_NODE
  for (const mode of ['exercise', 'restart']) {
    console.log(`Starting Electron scroll checks: ${mode}`)
    const child = spawn(electron, [fileURLToPath(import.meta.url), mode], { env, windowsHide: true, stdio: 'inherit', timeout: 60000 })
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve) })
    if (code !== 0) { process.exitCode = code || 1; break }
  }
} else {
  console.log('Electron scroll runner loaded')
  const { app, BrowserWindow } = await import('electron')
  app.setPath('userData', process.env.CHAT_SCROLL_PROFILE)
  app.disableHardwareAcceleration()
  let window
  const timeout = setTimeout(() => { console.error('Chat scroll regression timed out'); window?.destroy(); app.exit(1) }, 60000)
  // Do not top-level-await app.whenReady(): Electron waits for ESM evaluation before emitting ready.
  void app.whenReady().then(async () => {
    try {
      const mode = process.argv[2] || 'exercise'
      window = new BrowserWindow({ show: false, width: 1200, height: 850,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false, offscreen: true } })
      window.webContents.on('console-message', details => { if (details.level >= 2) console.error(details.message) })
      await window.loadURL(`${pathToFileURL(`${output}index.html`).href}?mode=${mode}`)
      const results = await window.webContents.executeJavaScript(`new Promise((resolve, reject) => {
        const start = Date.now(); const timer = setInterval(() => {
          if (window.chatScrollRegression) { clearInterval(timer); window.chatScrollRegression.run().then(resolve, reject) }
          else if (Date.now() - start > 10000) { clearInterval(timer); reject(new Error('Scroll fixture did not initialize')) }
        }, 20)
      })`)
      await writeFile(`${output}${mode}.json`, JSON.stringify(results, null, 2))
      await writeFile(`${output}${mode}.png`, (await window.webContents.capturePage()).toPNG())
      await window.webContents.executeJavaScript('window.chatScrollRegression.dispose()')
      await window.webContents.session.flushStorageData()
      console.log(`PASS (${mode}): ${results.length} real Electron checks\n${results.join('\n')}`)
      clearTimeout(timeout)
      window.destroy()
      app.quit()
    } catch (error) {
      console.error(error)
      clearTimeout(timeout)
      window?.destroy()
      app.exit(1)
    }
  })
}
