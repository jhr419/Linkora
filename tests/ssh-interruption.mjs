// Local TCP switch in front of the disposable guest SSH daemon. No SSH data is recorded.
import { once } from 'node:events'
import { createServer, connect } from 'node:net'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
export async function makeSwitch(config) {
  const text = readFileSync(config, 'utf8')
  assert(/^\s*Hostname\s+127\.0\.0\.1\s*$/im.test(text) && /^Host\s+lima-q\s*$/m.test(text))
  const sshPort = Number(text.match(/^\s*Port\s+(\d+)\s*$/im)?.[1])
  assert(sshPort > 1024 && sshPort <= 65535)
  const active = new Set()
  const server = createServer((client) => {
    active.add(client)
    const guest = connect(sshPort, '127.0.0.1')
    const end = () => {
      client.destroy()
      guest.destroy()
      active.delete(client)
    }
    for (const s of [client, guest]) {
      s.on('error', end)
      s.on('close', end)
    }
    client.pipe(guest)
    guest.pipe(client)
  })
  const listen = async (p) => {
    server.listen(p, '127.0.0.1')
    await once(server, 'listening')
  }
  await listen(0)
  const port = server.address().port
  const stop = () => {
    for (const c of active) c.destroy()
    if (server.listening) server.close()
  }
  return { port, stop, resume: () => listen(port) }
}
