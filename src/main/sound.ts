import { spawn } from 'node:child_process'

// Linux desktop mixing is intentionally restricted to the output monitor.
// Never attempt the default microphone on a missing monitor or permission error.
export function startOutputMonitor(frame: (b: Buffer) => void, error: (msg: string) => void) {
  const virtual = process.env.LINKORA_DESKTOP_KIND === 'virtual'
  if (virtual && (process.env.LINKORA_VIRTUAL_AUDIO !== 'ready' || !process.env.PULSE_SERVER)) {
    error('此虚拟桌面缺少独立音频服务')
    return () => {}
  }
  const source = spawn(
    '/usr/bin/parec',
    [
      '--client-name=Linkora',
      '--stream-name=Linkora Desktop',
      ...(virtual
        ? ['--server=' + process.env.PULSE_SERVER, '--device=linkora_virtual.monitor']
        : ['--device=@DEFAULT_MONITOR@']),
      '--raw',
      '--format=s16le',
      '--channels=2',
      '--rate=48000',
      '--latency-msec=30',
      '--process-time-msec=10',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  )
  let stop = false,
    part = Buffer.alloc(0)
  const chunkSize = 960 * 2 * 2
  const fail = () => {
    if (!stop)
      error(
        '系统声音不可用。Linux 需安装 pulseaudio-utils 并启用 PulseAudio 或 PipeWire Pulse 输出监视器。',
      )
    stop = true
  }
  source.once('error', fail)
  source.once('exit', fail)
  source.stdout.on('data', (buf: Buffer) => {
    if (stop) return
    const bytes = part.length ? Buffer.concat([part, buf]) : buf
    let begin = 0
    while (bytes.length - begin >= chunkSize) {
      frame(bytes.subarray(begin, begin + chunkSize))
      begin += chunkSize
    }
    part = Buffer.from(bytes.subarray(begin))
  })
  return () => {
    stop = true
    source.kill()
  }
}
