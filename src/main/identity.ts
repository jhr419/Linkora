import { generate } from 'selfsigned'
import { createHash, randomInt, timingSafeEqual, X509Certificate } from 'node:crypto'
import { readFileSync, writeFileSync, existsSync, renameSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { TLSSocket } from 'node:tls'
import { ALPN, cleanId } from '../shared/model'

export type Identity = { key: string; cert: string; fingerprint: string; id: string }
export type Vault = {
  isAsyncEncryptionAvailable(): Promise<boolean>
  encryptStringAsync(text: string): Promise<Buffer>
  decryptStringAsync(value: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>
}
export function savePrivate(path: string, data: object) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = path + '.' + process.pid + '.' + randomInt(1000000) + '.tmp'
  writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx' })
  renameSync(tmp, path)
}
export function digest(raw: Buffer) {
  return createHash('sha256').update(raw).digest('hex').toUpperCase()
}
export function identity(cert: string, key: string): Identity {
  const fingerprint = digest(new X509Certificate(cert).raw)
  return { key, cert, fingerprint, id: fingerprint.slice(0, 20) }
}
export async function generateIdentity() {
  const { cert, private: key } = await generate([{ name: 'commonName', value: 'Linkora Device' }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    notBeforeDate: new Date(Date.now() - 86400000),
    notAfterDate: new Date(Date.now() + 10 * 365 * 86400000),
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true },
      { name: 'extKeyUsage', clientAuth: true, serverAuth: true },
    ],
  })
  return identity(cert, key)
}
export async function openIdentity(path: string, vault?: Vault, mode: 'desktop' | 'virtual' = 'desktop') {
  let record = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : undefined
  // A fresh headless login has no person at the keyring prompt. Never open that
  // prompt just to create a new device. Existing protected records ALWAYS require
  // their original vault and must never be silently replaced or downgraded.
  if (mode === 'virtual' && !record?.protected) vault = undefined
  let id: Identity,
    save = false
  if (record?.protected) {
    if (!vault) throw Error('无法使用系统密钥库，未替换设备身份')
    const data = await vault.decryptStringAsync(Buffer.from(record.protected, 'base64'))
    id = identity(record.cert, data.result)
    save = data.shouldReEncrypt
  } else if (record) {
    if (!record.key || !record.cert) throw Error('设备身份文件异常，未自动覆盖')
    id = identity(record.cert, record.key)
    save = !!vault && (await vault.isAsyncEncryptionAvailable())
  } else {
    id = await generateIdentity()
    save = true
  }
  if (save) {
    if (vault && (await vault.isAsyncEncryptionAvailable())) {
      record = { cert: id.cert, protected: (await vault.encryptStringAsync(id.key)).toString('base64') }
    } else {
      if (record?.protected) throw Error('系统密钥库暂时不可用')
      record = { cert: id.cert, key: id.key }
    }
    savePrivate(path, record)
  }
  return { id, vault: record.protected ? ('system' as const) : ('private' as const) }
}
// Both sides authenticate the actual certificate from TLS. We never trust IDs sent in JSON.
export function verifyPeer(socket: TLSSocket, expected?: { id: string; fingerprint?: string }) {
  const raw = socket.getPeerCertificate()?.raw
  if (!raw || socket.alpnProtocol !== ALPN || socket.getProtocol() !== 'TLSv1.3')
    throw Error('对端没有提供有效的 Linkora 设备证书')
  const cert = new X509Certificate(raw)
  if (
    Date.parse(cert.validTo) < Date.now() ||
    Date.parse(cert.validFrom) > Date.now() ||
    !cert.verify(cert.publicKey)
  )
    throw Error('设备证书无效或已过期，请检查两台电脑的日期')
  const fingerprint = digest(raw),
    id = fingerprint.slice(0, 20)
  if (
    expected &&
    (id !== cleanId(expected.id) ||
      (expected.fingerprint !== undefined && expected.fingerprint !== fingerprint))
  )
    throw Error('设备证书与目标 ID 不符，已阻止连接。请在目标机上核对完整指纹')
  return { id, fingerprint }
}
export class PairingCode {
  code = ''
  expires = 0
  private attempts = 0
  constructor(private now = () => Date.now()) {}
  get active() {
    return this.expires > this.now() && this.code.length > 0
  }
  renew() {
    this.code = String(randomInt(100000000)).padStart(8, '0')
    this.expires = this.now() + 600000
    this.attempts = 0
    return this.code
  }
  clear() {
    this.expires = 0
    this.code = ''
  }
  consume(pin: unknown) {
    if (!this.active) return false
    if (
      typeof pin !== 'string' ||
      !/^\d{8}$/.test(pin) ||
      !timingSafeEqual(Buffer.from(pin), Buffer.from(this.code))
    ) {
      if (++this.attempts >= 5) this.clear()
      return false
    }
    this.clear()
    return true
  }
}
