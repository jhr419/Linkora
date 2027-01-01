import React, { useState } from 'react'
import { presets, standardSticks, type Sticks } from '../shared/gamepad'
import { type KeyScheme, keyText, validPadCode } from '../shared/keymap'
import { notify } from './util'

const labels = [
  'A / ×',
  'B / ○',
  'X / □',
  'Y / △',
  'LB',
  'RB',
  'LT',
  'RT',
  '选择',
  '开始',
  'L3',
  'R3',
  '↑',
  '↓',
  '←',
  '→',
]
const templates = presets()
const mouse = ['左键', '中键', '右键']
const display = (v: string) => (v.startsWith('Mouse') ? mouse[Number(v.slice(-1))] : keyText(v) || '无')
type Props = { scheme: KeyScheme; onChange: (s: KeyScheme) => void; manageKeys: () => void }
export function GameSettings({ scheme, onChange, manageKeys }: Props) {
  const [focus, setFocus] = useState<number>()
  const [draft, setDraft] = useState(-1)
  const [undo, setUndo] = useState<Pick<KeyScheme, 'buttons' | 'sticks'>>()
  const sticks = scheme.sticks || standardSticks
  function update(patch: Partial<Sticks>) {
    onChange({ ...scheme, sticks: { ...sticks, ...patch } })
  }
  function bind(i: number, code: string) {
    if (!validPadCode(code)) return notify('暂不支持该按键')
    const buttons = [...scheme.buttons]
    buttons[i] = code
    onChange({ ...scheme, buttons })
  }
  function record(e: React.KeyboardEvent<HTMLInputElement>, i: number) {
    if (e.key === 'Tab' || e.repeat) return
    e.preventDefault()
    bind(i, e.code === 'Backspace' ? '' : e.code)
  }
  return (
    <>
      <div className="pad-header row">
        <select aria-label="选择手柄布局" value={draft} onChange={(e) => setDraft(Number(e.target.value))}>
          <option value="-1">选择内置布局</option>
          {templates.map((v, i) => (
            <option value={i} key={v.name}>
              {v.name}
            </option>
          ))}
        </select>
        <button
          className="btn secondary small"
          disabled={draft < 0}
          onClick={() => {
            const t = templates[draft]
            setUndo({ buttons: scheme.buttons, sticks })
            onChange({ ...scheme, buttons: t.buttons, sticks: t.sticks })
            setFocus(undefined)
            setDraft(-1)
            notify('已应用「' + t.name + '」布局')
          }}
        >
          应用
        </button>
      </div>
      {draft >= 0 && <p className="tiny">{templates[draft].about}。只替换手柄设置。</p>}
      <div className="pad-map">
        {labels.map((label, i) => (
          <label key={i} className={focus === i ? 'pad-focus' : ''}>
            {label}
            <input
              readOnly
              aria-label={'绑定手柄 ' + label}
              title="按键盘改键，退格键清空，或选下方鼠标键"
              value={display(scheme.buttons[i])}
              onFocus={() => setFocus(i)}
              onKeyDown={(e) => record(e, i)}
            />
          </label>
        ))}
      </div>
      {focus === undefined ? (
        <p className="tiny">点击按钮框，再按键盘或选鼠标键。关闭面板后生效。</p>
      ) : (
        <div className="pad-bind row">
          <b>{labels[focus]}</b>
          {[...mouse, '清除'].map((label, i) => (
            <button className="link" key={label} onClick={() => bind(focus, i === 3 ? '' : 'Mouse' + i)}>
              {label}
            </button>
          ))}
        </div>
      )}
      <details className="pad-sticks">
        <summary>摇杆与灵敏度</summary>
        <div className="two-fields">
          <label className="field">
            <span>左摇杆</span>
            <select
              value={sticks.left}
              onChange={(e) => update({ left: e.target.value as Sticks['left'] })}
            >
              <option value="wasd">W A S D</option>
              <option value="arrows">方向键</option>
              <option value="off">关闭</option>
            </select>
          </label>
          <label className="field">
            <span>右摇杆</span>
            <select
              value={sticks.right}
              onChange={(e) => update({ right: e.target.value as Sticks['right'] })}
            >
              <option value="pointer">鼠标</option>
              <option value="off">关闭</option>
            </select>
          </label>
        </div>
        <label>
          鼠标速度
          <input
            type="range"
            step={5}
            min={20}
            max={200}
            value={sticks.speed}
            onChange={(e) => update({ speed: Number(e.target.value) })}
          />
          <span>{sticks.speed}%</span>
        </label>
        <label>
          摇杆死区
          <input
            type="range"
            min={5}
            max={60}
            value={sticks.dead}
            onChange={(e) => update({ dead: Number(e.target.value) })}
          />
          <span>{sticks.dead}%</span>
        </label>
        <label>
          <input
            type="checkbox"
            checked={sticks.invertY}
            onChange={(e) => update({ invertY: e.target.checked })}
          />
          反转鼠标纵轴
        </label>
      </details>
      <div className="between">
        <button
          className="link"
          onClick={() => {
            if (undo) {
              onChange({ ...scheme, ...undo })
              setUndo(undefined)
            } else {
              setUndo({ buttons: scheme.buttons, sticks })
              onChange({ ...scheme, buttons: templates[0].buttons, sticks: standardSticks })
            }
          }}
        >
          {undo ? '撤销布局替换' : '恢复默认'}
        </button>
        <button className="link" onClick={manageKeys}>
          按键方案
        </button>
      </div>
    </>
  )
}
