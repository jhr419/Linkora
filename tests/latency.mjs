// For the two isolated test endpoints ONLY. The Linkora payload remains end-to-end TLS.
// Delay each direction 55 ms, then limit each stream to roughly 6 Mbit/s.
// Works without system-level network configuration or changing other apps' traffic.
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { once } from 'node:events'
const require = createRequire(import.meta.url)
const { Shells } = require('../src/main/ssh.ts')
export async function delayedPath(address, config, port) {
  const tunnels = new Shells(() => {}, config, true)
  // One timer per direction. Per-chunk timers can fire out of order in Node
  // when adjacent delays round to the same millisecond. TCP always preserves order.
  const delayed = (input, output) => {
    let at = 0,
      queued = 0,
      timer,
      blocked = false
    const pending = []
    const pump = () => {
      timer = undefined
      if (output.destroyed || blocked) return
      while (pending.length) {
        const remaining = pending[0].at - performance.now()
        if (remaining > 0) {
          timer = setTimeout(pump, Math.ceil(remaining))
          return
        }
        const { data } = pending.shift()
        queued -= data.length
        if (!output.write(data)) {
          blocked = true
          input.pause()
          output.once('drain', () => {
            blocked = false
            if (queued < 64 * 1024 && !input.destroyed) input.resume()
            pump()
          })
          return
        }
        if (queued < 64 * 1024 && !input.destroyed) input.resume()
      }
    }
    output.once('close', () => {
      clearTimeout(timer)
      pending.length = 0
    })
    input.on('data', (data) => {
      if (output.destroyed) return
      at = Math.max(at, performance.now() + 55) + data.length / 750
      queued += data.length
      pending.push({ data, at })
      if (queued > 128 * 1024) input.pause()
      if (!timer && !blocked) pump()
    })
  }
  const sockets = new Set()
  const server = createServer(async (client) => {
    const c = new AbortController()
    sockets.add(client)
    client.on('error', () => client.destroy())
    client.once('close', () => {
      sockets.delete(client)
      c.abort()
    })
    try {
      const { socket, id } = await tunnels.tunnel({ mode: 'ssh', address, port, sshPort: 0 }, c.signal)
      if (client.destroyed) {
        tunnels.close(id)
        return
      }
      client.once('close', () => {
        socket.destroy()
        tunnels.close(id)
      })
      socket.on('error', () => client.destroy())
      socket.once('close', () => {
        setTimeout(() => client.end(), 350)
      })
      delayed(client, socket)
      delayed(socket, client)
    } catch {
      client.destroy()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return {
    port: server.address().port,
    cut() {
      for (const s of sockets) s.destroy()
    },
    close() {
      server.close()
      for (const s of sockets) s.destroy()
      tunnels.destroy()
    },
  }
}
