import { randomUUID } from 'node:crypto'
import type { SessionInfo, WallEntry } from '../shared/model'

type View = {
  info: SessionInfo
  request: (token: string) => void
  focus: () => void
  pending?: string
  expires?: number
}

// This index contains existing viewer sessions only, never images. A request can
// be fulfilled once, by that viewer, while the same session is still sharing.
export class Wall {
  private views = new Map<string, View>()
  constructor(private now = () => Date.now()) {}
  register(info: SessionInfo, request: View['request'], focus: View['focus']) {
    if (info.role !== 'viewer' || info.onlyFiles) return
    const key = randomUUID()
    this.views.set(key, { info, request, focus })
    return key
  }
  remove(key?: string) {
    if (key) this.views.delete(key)
  }
  listing(): WallEntry[] {
    return [...this.views].map(([key, view]) => {
      const { peer, id, mode, grants, os, sharingPaused } = view.info
      if (sharingPaused) view.pending = undefined
      return {
        key,
        peer,
        id,
        mode,
        control: grants.control && (!view.info.inputState || view.info.inputState === 'ready'),
        os,
        paused: sharingPaused,
      }
    })
  }
  refresh() {
    const now = this.now()
    for (const view of this.views.values()) {
      if (view.info.sharingPaused) continue
      if (view.pending && (view.expires || 0) > now) continue
      view.pending = randomUUID()
      view.expires = now + 1000
      view.request(view.pending)
    }
  }
  accept(key: string | undefined, token: unknown, frame: unknown) {
    const view = key && this.views.get(key)
    if (
      !view ||
      !view.pending ||
      token !== view.pending ||
      (view.expires || 0) < this.now() ||
      view.info.sharingPaused
    )
      return
    view.pending = undefined
    if (
      typeof frame !== 'string' ||
      frame.length > 256 * 1024 ||
      !frame.startsWith('data:image/jpeg;base64,')
    )
      return
    return { key, frame }
  }
  focus(key: string) {
    const view = this.views.get(key)
    if (!view) throw Error('此桌面会话已结束')
    view.focus()
  }
}
