// The presets describe ordinary keyboard bindings, independent of any game or driver.
export const gameDefault = [
  'Space',
  'KeyE',
  'KeyR',
  'KeyF',
  'KeyQ',
  'ShiftLeft',
  'Mouse2',
  'Mouse0',
  'Tab',
  'Escape',
  'ControlLeft',
  'KeyC',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
]

export type Sticks = {
  left: 'wasd' | 'arrows' | 'off'
  right: 'pointer' | 'off'
  speed: number
  dead: number
  invertY: boolean
}
export const standardSticks: Sticks = {
  left: 'wasd',
  right: 'pointer',
  speed: 100,
  dead: 18,
  invertY: false,
}
export function readSticks(value: unknown): Sticks {
  const v = value as Sticks
  if (
    !v ||
    !['wasd', 'arrows', 'off'].includes(v.left) ||
    !['pointer', 'off'].includes(v.right) ||
    !Number.isInteger(v.speed) ||
    v.speed < 20 ||
    v.speed > 200 ||
    !Number.isInteger(v.dead) ||
    v.dead < 5 ||
    v.dead > 60 ||
    typeof v.invertY !== 'boolean'
  )
    throw Error('摇杆配置无效，请检查灵敏度和死区')
  return { left: v.left, right: v.right, speed: v.speed, dead: v.dead, invertY: v.invertY }
}
type Layout = { name: string; about: string; buttons: string[]; sticks: Sticks }
const arrows = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']
const layouts = () =>
  [
    ['通用动作', '跳跃、交互和常规移动', gameDefault, {}],
    [
      '射击',
      'LT 瞄准、RT 开火、X 换弹、L3 奔跑',
      [
        'Space',
        'ControlLeft',
        'KeyR',
        'KeyQ',
        'KeyG',
        'KeyE',
        'Mouse2',
        'Mouse0',
        'Tab',
        'Escape',
        'ShiftLeft',
        'KeyV',
        'Digit1',
        'Digit2',
        'Digit3',
        'Digit4',
      ],
      { speed: 78 },
    ],
    [
      '竞速',
      'RT 油门、LT 刹车、A 手刹、LB / RB 换挡',
      [
        'Space',
        'KeyR',
        'KeyC',
        'KeyF',
        'KeyQ',
        'KeyE',
        'KeyS',
        'KeyW',
        'Tab',
        'Escape',
        'KeyH',
        'KeyV',
        ...arrows,
      ],
      { right: 'off' },
    ],
    [
      '平台跳跃',
      '方向键移动，A 跳跃、X 动作',
      [
        'KeyZ',
        'KeyC',
        'KeyX',
        'KeyA',
        'ShiftLeft',
        'KeyS',
        'KeyQ',
        'KeyW',
        'Backspace',
        'Enter',
        'ControlLeft',
        'Escape',
        ...arrows,
      ],
      { left: 'arrows', right: 'off' },
    ],
    [
      '即时策略',
      'WASD 平移视野，扳机选择和移动，方向键切换编组',
      [
        'Mouse0',
        'Mouse2',
        'KeyA',
        'KeyS',
        'ControlLeft',
        'ShiftLeft',
        'Mouse2',
        'Mouse0',
        'Tab',
        'Escape',
        'Space',
        'Mouse1',
        'Digit1',
        'Digit2',
        'Digit3',
        'Digit4',
      ],
      { speed: 115 },
    ],
    [
      '桌面浏览',
      '右摇杆移动鼠标，A / B 左右键，肩键翻页',
      [
        'Mouse0',
        'Mouse2',
        'Enter',
        'Escape',
        'PageUp',
        'PageDown',
        'Mouse2',
        'Mouse0',
        'Tab',
        'Space',
        'Home',
        'End',
        ...arrows,
      ],
      { left: 'arrows', speed: 65 },
    ],
  ] as const
export function presets(): Layout[] {
  return layouts().map(([name, about, buttons, overrides]) => ({
    name,
    about,
    buttons: [...buttons],
    sticks: { ...standardSticks, ...overrides },
  }))
}
export function interpretPad(
  pad: Pick<Gamepad, 'axes' | 'buttons'>,
  buttons: string[],
  sticks: Sticks,
  elapsed: number,
) {
  const held = new Set<string>()
  for (let i = 0; i < Math.min(16, pad.buttons.length); i++)
    if (pad.buttons[i].pressed && buttons[i]) held.add(buttons[i])
  const axis = (i: number) => (Number.isFinite(pad.axes[i]) ? Math.max(-1, Math.min(1, pad.axes[i])) : 0)
  const threshold = Math.max(0.35, sticks.dead / 100)
  if (sticks.left !== 'off') {
    const [up, down, left, right] = sticks.left === 'arrows' ? arrows : ['KeyW', 'KeyS', 'KeyA', 'KeyD']
    if (axis(0) < -threshold) held.add(left)
    if (axis(0) > threshold) held.add(right)
    if (axis(1) < -threshold) held.add(up)
    if (axis(1) > threshold) held.add(down)
  }
  const move = (n: number) => {
    const dead = sticks.dead / 100
    if (sticks.right === 'off' || Math.abs(n) <= dead) return 0
    const scale = (Math.abs(n) - dead) / (1 - dead)
    const amount = Math.pow(scale, 1.5) * (sticks.speed / 100) * Math.min(40, Math.max(1, elapsed))
    return Math.sign(n) * amount
  }
  return { held, dx: move(axis(2)), dy: move(axis(3)) * (sticks.invertY ? -1 : 1) }
}
