// One-shot hidden Electron fixture; no dev server or live account.
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdir, writeFile } from 'node:fs/promises'
const output = fileURLToPath(new URL('../node_modules/.cache/file-card-ui/', import.meta.url))

if (!process.versions.electron) {
  const { build } = await import('vite')
  const { default: vue } = await import('@vitejs/plugin-vue')
  const { spawn } = await import('node:child_process')
  const { default: electron } = await import('electron')
  await build({ configFile: false, root: fileURLToPath(new URL('./file-card-fixture', import.meta.url)),
    base: './', plugins: [vue()], publicDir: false, build: { outDir: output, emptyOutDir: true } })
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(electron, [fileURLToPath(import.meta.url)], { env, windowsHide: true, stdio: 'inherit', timeout: 60000 })
  process.exitCode = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => resolve(code ?? 1)) })
} else {
  const { app, BrowserWindow } = await import('electron')
  app.setPath('userData', `${output}profile`)
  app.disableHardwareAcceleration()
  let window
  const timeout = setTimeout(() => { console.error('File card regression timed out'); window?.destroy(); app.exit(1) }, 55000)
  void app.whenReady().then(async () => {
    try {
      await mkdir(output, { recursive: true })
      window = new BrowserWindow({ show: false, width: 1024, height: 850,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, backgroundThrottling: false, offscreen: true } })
      await window.loadURL(pathToFileURL(`${output}index.html`).href)
      const results = await window.webContents.executeJavaScript('window.fileCardRegression.run()')
      for (const dark of [false, true]) {
        await window.webContents.executeJavaScript(`window.fileCardRegression.theme(${dark})`)
        await writeFile(`${output}${dark ? 'dark' : 'light'}.png`, (await window.webContents.capturePage()).toPNG())
      }
      await writeFile(`${output}results.json`, JSON.stringify(results, null, 2))
      console.log(`PASS: ${results.length} real Electron file-card checks\n${results.join('\n')}`)
      await window.webContents.executeJavaScript('window.fileCardRegression.dispose()')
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
