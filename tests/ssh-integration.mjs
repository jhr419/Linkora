// Optional test. Point only at a dedicated SSH fixture using a test-only OpenSSH config.
import { createRequire } from 'node:module'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
const require = createRequire(import.meta.url)
const { Shells } = require('../src/main/ssh.ts')
const config = process.env.LK_TEST_CONFIG
const address = process.env.LK_TEST_HOST
const port = Number(process.env.LK_TEST_PORT)
assert(config && address && port, 'Set LK_TEST_CONFIG, LK_TEST_HOST and LK_TEST_PORT')
const output = {}
const manager = new Shells((e) => {
  if (e.type === 'data') output[e.id] = (output[e.id] || '') + e.data
}, config)
try {
  const { socket, id } = await manager.tunnel(
    { address, mode: 'ssh', port, sshPort: 0 },
    AbortSignal.timeout(15000),
  )
  let answer = ''
  socket.write('GET / HTTP/1.0\r\nHost: localhost\r\n\r\n')
  for await (const part of socket) answer += String(part)
  assert.match(answer, /^HTTP\/1\.\d 200/)
  console.log('OpenSSH forwarding OK')
  manager.close(id)
  const terminal = manager.start({ kind: 'terminal', address, sshPort: 0 })
  await wait(900)
  manager.write(terminal, "printf 'Linkora-%s-PTY\\n' 2468\r")
  for (let n = 0; n < 30 && !output[terminal]?.includes('Linkora-2468-PTY'); n++) await wait(120)
  assert.match(output[terminal] || '', /Linkora-2468-PTY/)
  console.log('Interactive PTY OK')
  manager.write(terminal, 'exit\r')
  if (process.env.LK_TEST_WOL) {
    const wake = manager.start({
      kind: 'wake',
      address,
      sshPort: 0,
      broadcast: '127.0.0.1',
      mac: '02-12-34-56-78-9A',
    })
    for (let n = 0; n < 30 && !output[wake]?.includes('02:12:34:56:78:9a'); n++) await wait(120)
    assert.match(output[wake] || '', /02:12:34:56:78:9a/i)
    console.log('SSH Wake-on-LAN loopback fixture sent')
  }
} finally {
  manager.destroy()
}
