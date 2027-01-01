import React, { useState } from 'react'
import { Check, ChevronRight, Copy, KeyRound, Plus, Trash2, Undo2 } from 'lucide-react'
import {
  Shortcut,
  KeyScheme,
  readScheme,
  defaultScheme,
  describe,
  pressFromEvent,
  cleanShortcut,
} from '../shared/keymap'
import { api, errorMessage, Modal, notify, Tip } from './util'

export function loadKeys() {
  try {
    const previous = localStorage.getItem('linkora-scheme')
    if (previous) return readScheme(previous)
    const pad = localStorage.getItem('key-mapping')
    if (pad) return readScheme(JSON.stringify({ ...defaultScheme(), buttons: JSON.parse(pad) }))
  } catch {}
  return defaultScheme()
}
type Props = { scheme: KeyScheme; onChange: (s: KeyScheme) => void; close: () => void }
const blank: Shortcut = { name: '', steps: [], interval: 240 }
export function Editor({ scheme, onChange, close }: Props) {
  const [form, setForm] = useState(blank)
  const [selected, select] = useState(-1)
  const [message, setMessage] = useState('')
  const [sharing, setSharing] = useState(false)
  const [text, setText] = useState('')
  const [preview, setPreview] = useState<KeyScheme>()
  function reset() {
    setForm(blank)
    select(-1)
    setMessage('')
  }
  function save() {
    try {
      const next = cleanShortcut(form)
      const list = [...scheme.shortcuts]
      if (selected === -1) list.push(next)
      else list[selected] = next
      onChange(readScheme(JSON.stringify({ ...scheme, shortcuts: list })))
      reset()
      notify('已保存到本机')
    } catch (e) {
      setMessage(errorMessage(e))
    }
  }
  function record(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) return
    e.preventDefault()
    if (e.repeat || e.nativeEvent.isComposing || form.steps.length >= 12) return
    const step = pressFromEvent(e)
    if (step) setForm({ ...form, steps: [...form.steps, step] })
  }
  return (
    <Modal title="自定义按键与方案" wide close={close}>
      <div className="tabs key-tabs">
        {['按键与组合键', '分享与导入'].map((n, i) => (
          <button
            key={i}
            className={!!i === sharing ? 'active' : ''}
            onClick={() => {
              setSharing(!!i)
              setMessage('')
            }}
          >
            {n}
          </button>
        ))}
      </div>
      {!sharing ? (
        <div className="scheme-editor">
          <p>录入远端需要的组合键。多步会按顺序执行一次，切换窗口或暂停会立即取消。</p>
          {scheme.shortcuts.length > 0 && (
            <div className="key-list">
              {scheme.shortcuts.map((k, i) => (
                <button
                  key={k.name}
                  onClick={() => {
                    select(i)
                    setForm(k)
                    setMessage('')
                  }}
                  className={'key-entry ' + (i === selected ? 'on' : '')}
                >
                  <KeyRound size={15} />
                  <b>{k.name}</b>
                  <small className="truncate grow">{describe(k.steps)}</small>
                  <ChevronRight size={15} />
                </button>
              ))}
            </div>
          )}
          <div className="row">
            <label className="field grow">
              <span>名称</span>
              <input
                placeholder="例如 保存并切换标签页"
                aria-label="按键名称"
                maxLength={22}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </label>
            <label className="field interval">
              <span>间隔（毫秒）</span>
              <input
                aria-label="按键间隔"
                type="number"
                min="60"
                max="2000"
                value={form.interval || ''}
                onChange={(e) => setForm({ ...form, interval: Number(e.target.value) })}
              />
            </label>
          </div>
          <div className="row">
            <label className="field grow">
              <span>录入步骤 · {form.steps.length} / 12</span>
              <input
                aria-label="录入按键"
                readOnly
                onKeyDown={record}
                placeholder="点此后依次按下组合键"
                value={describe(form.steps)}
              />
            </label>
            <button
              className="btn outline small scheme-undo"
              disabled={!form.steps.length}
              onClick={() => setForm({ ...form, steps: form.steps.slice(0, -1) })}
              title="撤销最后一步"
            >
              <Undo2 size={14} />
              撤销
            </button>
          </div>
          <div className="row scheme-extra">
            <span className="tiny">补充按键</span>
            {['Tab', 'Escape', 'Enter', 'Space'].map((code) => (
              <button
                key={code}
                className="btn secondary small"
                disabled={form.steps.length >= 12}
                onClick={() => setForm({ ...form, steps: [...form.steps, [code]] })}
              >
                {code === 'Escape' ? 'Esc' : code}
              </button>
            ))}
          </div>
          {!!form.steps.length && <div className="preview-keys">{describe(form.steps)}</div>}
          {selected >= 0 && (
            <button
              className="link red-text"
              onClick={() => {
                onChange({ ...scheme, shortcuts: scheme.shortcuts.filter((_, i) => i !== selected) })
                reset()
              }}
            >
              <Trash2 size={14} />
              删除此按键
            </button>
          )}
        </div>
      ) : (
        <>
          <p>方案包含自定义按键、16 个手柄按钮和摇杆选项。仅将这些定义复制到本机剪贴板。</p>
          <button
            className="btn secondary full"
            onClick={() =>
              api
                .call('copy', JSON.stringify(scheme))
                .then(() => notify('已复制方案'))
                .catch((e) => setMessage(errorMessage(e)))
            }
          >
            <Copy size={15} />
            复制当前方案
          </button>
          <label className="field">
            <span>导入另一份方案</span>
            <textarea
              aria-label="导入按键方案"
              placeholder="在这里粘贴 Linkora 方案 JSON"
              maxLength={32769}
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                setMessage('')
                setPreview(undefined)
              }}
            />
          </label>
          {preview && (
            <>
              <Tip warning>确认后将替换此电脑的当前方案。导入不会触发按键，请先核对每个步骤。</Tip>
              <div className="preview-keys">手柄 · {preview.buttons.map((v) => v || '无').join(' / ')}</div>
              {preview.sticks && (
                <div className="preview-keys">
                  左摇杆 ·{' '}
                  {preview.sticks.left === 'wasd'
                    ? 'WASD'
                    : preview.sticks.left === 'arrows'
                      ? '方向键'
                      : '关闭'}
                  　 右摇杆 · {preview.sticks.right === 'off' ? '关闭' : '鼠标'}　 速度{' '}
                  {preview.sticks.speed}%　死区 {preview.sticks.dead}%　反转纵轴{' '}
                  {preview.sticks.invertY ? '开' : '关'}
                </div>
              )}
              {preview.shortcuts.map((k) => (
                <p className="preview-keys" key={k.name}>
                  <b>{k.name}</b>　{describe(k.steps)}
                </p>
              ))}
            </>
          )}
        </>
      )}
      {message && <Tip warning>{message}</Tip>}
      <div className="modal-actions">
        {!sharing && selected >= 0 && (
          <button className="link left" onClick={reset}>
            <Plus size={14} />
            新增
          </button>
        )}
        <button className="btn outline" onClick={close}>
          完成
        </button>
        {sharing ? (
          <button
            className="btn primary"
            disabled={!text}
            onClick={() => {
              try {
                if (!preview) setPreview(readScheme(text))
                else {
                  onChange(preview)
                  notify('已导入方案')
                  close()
                }
              } catch (e) {
                setMessage(errorMessage(e))
              }
            }}
          >
            {preview ? '确认替换' : '预览方案'}
          </button>
        ) : (
          <button className="btn primary" disabled={!form.steps.length || !form.name.trim()} onClick={save}>
            <Check size={15} />
            {selected < 0 ? '保存按键' : '保存修改'}
          </button>
        )}
      </div>
    </Modal>
  )
}
