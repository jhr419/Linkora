// Only run in the disposable x86_64 lab. Never pass a secret in process args, logs, or test artifacts.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
const config = process.env.LK_TEST_CONFIG,
  alias = process.env.LK_TEST_HOST
assert(config && existsSync(config) && /^lab-(ubu|deb)$/.test(alias))
const secret = randomBytes(18).toString('hex')
function remote(cmd, answers = [], exit = 0) {
  return new Promise((resolve, reject) => {
    let output = '',
      step = 0,
      buffer = ''
    const params = [
      '-F',
      config,
      '-o',
      'BatchMode=yes',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'ConnectTimeout=15',
    ]
    const p = spawn('/usr/bin/ssh', [...params, ...(answers.length ? ['-tt'] : []), alias, cmd], {
      stdio: 'pipe',
      timeout: 50000,
    })
    for (const stream of [p.stdout, p.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', (chunk) => {
        output += chunk
        buffer += chunk
        if (step < answers.length && buffer.includes(answers[step][0])) {
          p.stdin.write(answers[step++][1] + '\n')
          buffer = ''
        }
      })
    }
    p.on('error', reject)
    p.on('close', (rc) => {
      try {
        assert(!output.includes(secret), 'input echoed')
        assert.equal(step, answers.length, 'terminal interaction')
        assert.equal(rc, exit, 'remote exit code')
        resolve(output.trim())
      } catch (e) {
        reject(e)
      }
    })
  })
}
assert.equal(
  await remote('test -f ~/lab/cli-test-machine && whoami && hostname'),
  'tester\nlk-' + alias.slice(4),
)
const state = async () => JSON.parse(await remote('linkora-host status --virtual --json')).instances.virtual
const before = await state()
assert(
  before.listening &&
    !before.locked &&
    !before.session &&
    !before.pending &&
    !before.hasPasscode &&
    before.trustedCount === 0,
)
assert((await remote('linkora-host passcode --virtual', [], 1)).includes('交互终端'))
const set = await remote('linkora-host passcode --virtual', [
  ['128 位）> ', secret],
  ['再次输入 > ', secret],
])
assert(set.includes('已设置'))
try {
  assert((await state()).hasPasscode)
  await remote('linkora-host lock --virtual')
  const locked = await state()
  assert(locked.locked && !locked.share && !locked.pending)
  assert((await remote('linkora-host invite --virtual', [], 1)).includes('锁定'))
  assert((await remote('linkora-host devices --virtual', [], 1)).includes('锁定'))
  assert((await remote('linkora-host unlock --virtual', [['安全码 > ', secret]])).includes('已解锁'))
  assert(!(await state()).locked)
  console.log('Passcode TTY input hidden. Lock, status redaction, denial and unlock OK.')
} finally {
  const current = await state()
  if (current.locked) await remote('linkora-host unlock --virtual', [['安全码 > ', secret]])
  if (current.hasPasscode)
    await remote('linkora-host passcode --virtual --remove', [['REMOVE > ', 'REMOVE']])
}
const result = await state()
assert(!result.hasPasscode && result.listening && !result.locked)
console.log('Passcode removed. Listening state and prior preferences restored.')
