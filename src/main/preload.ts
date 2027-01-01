import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { Bridge } from '../shared/model'
const events = new Set([
  'state',
  'sound-source',
  'notice',
  'transfer',
  'listing',
  'terminal',
  'desk',
  'media',
  'clipboard',
  'stats',
  'cursor',
  'connect-stage',
  'route',
  'wall-request',
  'wall-image',
])
const bridge: Bridge = {
  call(command, value) {
    return ipcRenderer.invoke('call', command, value)
  },
  on(name, handler) {
    if (!events.has(name)) throw Error('不支持该事件')
    const listener = (_: unknown, value: unknown) => handler(value)
    ipcRenderer.on('linkora:' + name, listener)
    return () => {
      ipcRenderer.removeListener('linkora:' + name, listener)
    }
  },
  media(sid, header, bytes) {
    return ipcRenderer.invoke('media', sid, header, bytes)
  },
  input(sid, ev) {
    ipcRenderer.send('input', sid, ev)
  },
  terminal(id, data) {
    ipcRenderer.send('terminal', id, data)
  },
  drop(files, target) {
    const paths = files.map((file) => webUtils.getPathForFile(file)).filter(Boolean)
    return ipcRenderer.invoke('call', 'upload-paths', { paths, target })
  },
}
contextBridge.exposeInMainWorld('linkora', bridge)
