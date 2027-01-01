import { _electron as electron } from 'playwright'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
const base = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const artifact = resolve(process.env.LK_TEST_OUTPUT || join(base, 'build', 'qa'))
mkdirSync(artifact, { recursive: true })
export async function launch(name, extraEnv = {}) {
  const profile = mkdtempSync(join(tmpdir(), 'lk-' + name + '-'))
  const app = await electron.launch({
    args: [
      base,
      '--mute-audio',
      '--user-data-dir=' + profile,
      '--disable-extensions',
      '--disable-dev-shm-usage',
    ],
    cwd: base,
    env: { ...process.env, LINKORA_LAB: '1', LINKORA_LAB_DIR: profile, ...extraEnv },
    timeout: 20000,
  })
  const errors = []
  app.process().stderr?.on('data', (b) => {
    const text = b.toString().trim()
    if (text && (!text.includes('Electron Security Warning') || process.env.LK_DEBUG))
      console.log('electron:', text.slice(0, 600))
  })
  app.on('console', (msg) => {
    if (['error', 'warning'].includes(msg.type())) console.log('app:', msg.text().slice(0, 400))
  })
  const page = await app.firstWindow({ timeout: 15000 })
  page.setDefaultTimeout(12000)
  page.on('pageerror', (e) => {
    console.log(name, e.message)
    errors.push(e.message)
  })
  page.on('console', (e) => {
    if (['error', 'warning'].includes(e.type())) console.log(name, e.text().slice(0, 400))
  })
  await page.waitForLoadState('domcontentloaded')
  const state = () => page.evaluate(() => window.linkora.call('state'))
  const close = async () => {
    await app.close().catch(() => {})
    rmSync(profile, { recursive: true, force: true })
  }
  const capture = async (filename = name) => {
    const f = join(artifact, filename + '.png')
    await page.waitForTimeout(220)
    const bytes = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'),
    )
    const { writeFileSync } = await import('node:fs')
    writeFileSync(f, Buffer.from(bytes, 'base64'))
  }
  return { app, page, profile, state, close, capture, errors }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const a = await launch('home')
  try {
    await a.page.evaluate(async () => {
      const api = window.linkora
      const s = await api.call('state')
      await api.call('settings', { ...s.preferences, name: 'MacBook Air' })
    })
    await a.page.waitForTimeout(950)
    console.log((await a.page.locator('body').innerText()).slice(0, 650))
    const st = await a.state()
    console.log(st.version, st.access, st.listening)
    await a.capture()
  } finally {
    await a.close()
  }
}
