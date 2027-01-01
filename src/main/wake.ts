import { createSocket } from 'node:dgram'
import { isIPv4 } from 'node:net'
export function magic(mac: string) {
  const raw = mac.replace(/[:-]/g, '').toLowerCase()
  if (!/^[a-f0-9]{12}$/.test(raw) || /^0{12}$|^f{12}$/.test(raw))
    throw Error('请填写正确的目标网卡 MAC 地址')
  const addr = Buffer.from(raw, 'hex')
  if (addr[0] & 1) throw Error('请使用目标网卡的单播 MAC 地址')
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(addr)])
}
export async function wake(mac: string, broadcast: string) {
  if (!isIPv4(broadcast)) throw Error('广播地址必须是 IPv4 地址')
  const packet = magic(mac)
  await new Promise<void>((resolve, reject) => {
    const socket = createSocket('udp4')
    socket.once('error', (e) => {
      socket.close()
      reject(e)
    })
    socket.bind(0, () => {
      try {
        socket.setBroadcast(true)
        socket.send(packet, 9, broadcast, (e) => {
          socket.close()
          e ? reject(e) : resolve()
        })
      } catch (e) {
        socket.close()
        reject(e)
      }
    })
  })
}
