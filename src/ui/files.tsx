import React, { useEffect, useState } from 'react'
import {
  FolderOpen,
  ArrowDownToLine,
  ArrowUpFromLine,
  File,
  Folder,
  ChevronRight,
  House,
  RefreshCw,
  Check,
  ArrowUp,
  FolderUp,
  Download,
  Upload,
  X,
  Files,
  Monitor,
} from 'lucide-react'
import { api, run, useApp, Empty, moment, notify, errorMessage } from './util'
import { bytes } from '../shared/model'
const sub = (parent: string, child: string) => (parent ? parent + '/' + child : child)
const labels = {
  queued: '等待中',
  active: '传输中',
  failed: '失败',
  complete: '已完成',
  hashing: '正在校验',
  canceled: '已停止',
}
export function Tasks() {
  const { rows, clearFinished } = useApp()
  return (
    <section className="card task-card">
      <div className="between">
        <h3>传输任务 {rows.length > 0 && <span className="counter">{rows.length}</span>}</h3>
        <button className="link subtle" onClick={clearFinished}>
          清除已结束
        </button>
      </div>
      {!rows.length ? (
        <p className="tiny blank">还没有传输任务</p>
      ) : (
        rows.map((row) => {
          const live = ['active', 'hashing', 'queued'].includes(row.status)
          const percent =
            row.status === 'complete' ? 100 : Math.round((row.progress * 100) / Math.max(1, row.size))
          return (
            <div className="task" key={row.id} data-status={row.status}>
              <span className="icon-tile">
                {row.direction === 'send' ? <ArrowUpFromLine size={17} /> : <ArrowDownToLine size={17} />}
              </span>
              <div className="grow clipped">
                <div className="between">
                  <span className="truncate" title={row.name}>
                    {row.name}
                  </span>
                  <span className={'tiny ' + (row.status === 'failed' ? 'red-text' : '')}>
                    {labels[row.status]} {live && percent + '%'}
                  </span>
                </div>
                <progress value={percent} max={100} />
                <div className="between tiny">
                  <span>
                    {row.error ||
                      (row.resumed ? '已续传 · ' : '') + bytes(row.progress) + ' / ' + bytes(row.size)}
                  </span>
                  {live && row.speed > 0 && <span>{bytes(row.speed)}/s</span>}
                </div>
              </div>
              {live ? (
                <button className="icon-btn" onClick={() => run('cancel-file', row.id)} title="停止传输">
                  <X size={15} />
                </button>
              ) : row.status === 'complete' ? (
                <Check size={16} className="good" />
              ) : null}
            </div>
          )
        })
      )}
    </section>
  )
}
export function FilesPage() {
  const { s, listing, rows, setPage } = useApp()
  const [selected, setSelected] = useState<string[]>([])
  const [drag, setDrag] = useState(false)
  const session = s.session
  const remote = session?.role === 'viewer' && session.grants.files && !session.sharingPaused
  const path = listing?.path || ''
  const page = listing?.page ?? 0,
    pages = listing?.pages ?? 1
  const list = (dir: string, n = 0) => {
    setSelected([])
    void run('list', { path: dir, page: n })
  }
  const done = rows.filter((r) => r.status === 'complete' && r.direction === 'send').length
  useEffect(() => {
    if (remote && !session?.sharingPaused) list(path, page)
  }, [remote, done, session?.sharingPaused])
  const up = () => list(path.split('/').slice(0, -1).join('/'))
  function pick(folder = false) {
    void run('pick-files', { folder, path })
  }
  return (
    <>
      {remote ? (
        <section
          className={'card explorer ' + (drag ? 'dragging' : '')}
          onDragOver={(e) => {
            e.preventDefault()
            setDrag(true)
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false)
          }}
          onDrop={(e) => {
            e.preventDefault()
            setDrag(false)
            void api.drop(Array.from(e.dataTransfer.files), path).catch((e) => notify(errorMessage(e)))
          }}
        >
          <div className="between">
            <div className="row">
              <span className="icon-tile">
                <Monitor size={17} />
              </span>
              <h3>{session.peer}</h3>
            </div>
            <div className="row">
              <button className="btn outline small" onClick={() => pick(true)}>
                <FolderUp size={15} />
                上传文件夹
              </button>
              <button className="btn primary small" onClick={() => pick()}>
                <Upload size={15} />
                上传文件
              </button>
            </div>
          </div>
          <div className="folder-path">
            <button disabled={!path} onClick={up} title="上一级">
              <ArrowUp size={14} />
            </button>
            <button onClick={() => list('')}>
              <House size={14} />
              共享目录
            </button>
            {path &&
              path.split('/').map((part, i, array) => (
                <React.Fragment key={i}>
                  <ChevronRight size={13} />
                  <button onClick={() => list(array.slice(0, i + 1).join('/'))}>{part}</button>
                </React.Fragment>
              ))}
            <span className="grow" />
            <button onClick={() => list(path, page)} aria-label="刷新目录">
              <RefreshCw size={14} />
            </button>
          </div>
          <div className="file-head file-row">
            <input
              type="checkbox"
              checked={!!listing?.entries.length && selected.length === listing.entries.length}
              aria-label="全选"
              onChange={(e) =>
                setSelected(e.target.checked ? listing?.entries.map((a) => a.name) || [] : [])
              }
            />
            <span>文件名</span>
            <span>大小</span>
            <span>修改时间</span>
            <span />
          </div>
          <div className="file-body" key={path + '#' + page}>
            {!listing?.entries.length ? (
              <div className="drop-zone">
                <FolderOpen size={32} />
                <p>{listing ? '拖入文件或文件夹，发送到这台电脑' : '正在读取共享目录…'}</p>
              </div>
            ) : (
              listing.entries.map((e) => (
                <div className="file-row" key={e.name}>
                  <input
                    type="checkbox"
                    checked={selected.includes(e.name)}
                    onChange={(ev) =>
                      setSelected(
                        ev.target.checked ? [...selected, e.name] : selected.filter((n) => n !== e.name),
                      )
                    }
                  />
                  <button
                    title={e.name}
                    className="file-name"
                    onClick={() => (e.folder ? list(sub(path, e.name)) : setSelected([e.name]))}
                  >
                    {e.folder ? <Folder size={18} fill="#f9be58" color="#eda536" /> : <File size={18} />}
                    <span className="truncate">{e.name}</span>
                  </button>
                  <span className="tiny">{e.folder ? '—' : bytes(e.size)}</span>
                  <span className="tiny">{moment(e.modified)}</span>
                  <button
                    className="icon-btn"
                    title="下载到本机"
                    onClick={() => run('download', sub(path, e.name))}
                  >
                    <Download size={15} />
                  </button>
                </div>
              ))
            )}
          </div>
          <div className="between file-actions">
            <span className="tiny">
              {selected.length
                ? '已选择 ' + selected.length + ' 项'
                : (listing?.entries.length || 0) + ' 项 · 可拖入文件上传'}
            </span>
            {pages > 1 && (
              <div className="row">
                <button className="link" disabled={page === 0} onClick={() => list(path, page - 1)}>
                  上一页
                </button>
                <span className="tiny">
                  {page + 1} / {pages}
                </span>
                <button className="link" disabled={page + 1 >= pages} onClick={() => list(path, page + 1)}>
                  下一页
                </button>
              </div>
            )}
            <button
              className="btn secondary small"
              disabled={!selected.length}
              onClick={() => {
                selected.forEach((name) => void run('download', sub(path, name)))
                setSelected([])
              }}
            >
              下载到本机
            </button>
          </div>
        </section>
      ) : (
        <section className="card">
          <Empty
            icon={<Files size={30} />}
            title={
              session?.sharingPaused
                ? '被控端已暂停共享'
                : session
                  ? session.grants.files
                    ? '被控端正在共享文件夹'
                    : '本次连接未开放文件权限'
                  : '连接电脑后传输文件'
            }
            text={
              session?.sharingPaused
                ? '恢复后，重新发送相同文件即可续传。'
                : session?.role === 'host'
                  ? s.preferences.share
                  : '可单独连接文件，也可以在远程桌面中收发。重新发送相同内容可继续未完成的传输。'
            }
            action={
              !session ? (
                <button className="btn primary small" onClick={() => setPage('devices')}>
                  选择设备
                </button>
              ) : session.role === 'host' ? (
                <button className="btn outline" onClick={() => run('folder', 'share')}>
                  打开共享目录
                </button>
              ) : undefined
            }
          />
        </section>
      )}
      <div className="between receive-path">
        <span className="tiny truncate" title={s.downloads}>
          接收目录　{s.downloads}
        </span>
        <button className="link" onClick={() => run('folder', 'receive')}>
          <FolderOpen size={14} />
          打开目录
        </button>
      </div>
      <Tasks />
    </>
  )
}
