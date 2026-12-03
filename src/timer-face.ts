import { t } from './locale.ts'
import { FOCUS_OPTIONS, type Phase } from './model.ts'

const faces = {
  ready: { icon: 'play', label: t('Ready', '准备专注'), eyes: 'M-20 0v3 M20 0v3', mouth: 'M-8 13q8 8 16 0' },
  focus: { icon: 'circle-dot', label: t('Focusing', '专注中'), eyes: 'M-20 1v4 M20 1v4', mouth: 'M-5 15h10', brows: 'M-28 -8l13 4 M28 -8l-13 4' },
  overtime: { icon: 'timer', label: t('Focus overtime', '专注超时'), eyes: 'M-20 -1v6 M20 -1v6', mouth: 'M-4 15a4 5 0 1 0 8 0a4 5 0 1 0 -8 0', brows: 'M-28 -10q7 -6 15 -3 M14 -12q8 -5 14 1' },
  break: { icon: 'coffee', label: t('On break', '休息中'), eyes: 'M-28 0q8 9 16 0 M12 0q8 9 16 0', mouth: 'M-6 14q6 5 12 0' },
  'break-overtime': { icon: 'alarm-clock', label: t('Break overtime', '休息超时'), eyes: 'M-28 3q7 -5 14 0 M14 3q7 -5 14 0', mouth: 'M-5 16a5 7 0 1 0 10 0a5 7 0 1 0 -10 0' },
  empty: { icon: 'circle-dashed', label: t('Choose module', '待选模块'), eyes: 'M-22 0v3 M16 -1v3', mouth: 'M-6 16q4 -2 9 -1', brows: 'M8 -10q6 -5 13 -2' },
  limited: { icon: 'contrast', label: t('Near cutoff', '临近截止'), eyes: 'M-16 0v4 M23 0v4', mouth: 'M0 14q5 3 10 0', brows: 'M-24 -8h11 M15 -7l11 -4' },
  near: { icon: 'hourglass', label: t('Under 25 min', '不足一个番茄'), eyes: 'M-27 0l13 2 M14 2l13 -2', mouth: 'M-7 17q7 -5 14 0' },
  done: { icon: 'circle-check', label: t('Targets met', '计划已达标'), eyes: 'M-29 2q8 -13 16 0 M13 2q8 -13 16 0', mouth: 'M-12 12q12 19 24 0Z' },
  waiting: { icon: 'sunrise', label: t('Resting', '休眠中'), eyes: 'M-32 0q10 10 20 0 M12 0q10 10 20 0', mouth: 'M-4 17q4 4 8 0' },
  closed: { icon: 'moon', label: t('Closed', '今日已截止'), eyes: 'M-32 0q10 10 20 0 M12 0q10 10 20 0', mouth: 'M-4 17q4 4 8 0' },
}

export function timerFace(phase: Phase['name'], closed: boolean, choices: number, done: boolean, selected: boolean): keyof typeof faces {
  if (phase !== 'idle') return phase
  if (closed) return 'closed'
  if (!choices) return 'near'
  if (done) return 'done'
  if (choices < FOCUS_OPTIONS.length) return 'limited'
  return selected ? 'ready' : 'empty'
}

export function drawTimerFace(fruit: HTMLElement, state: keyof typeof faces) {
  const face = faces[state]
  const svg = fruit.createSvg('svg', { cls: 'op-expression', attr: { viewBox: '0 0 264 264', 'aria-hidden': 'true' } })
  const group = svg.createSvg('g', { attr: { transform: 'translate(132 ' + (state === 'closed' ? 131 : 103) + ')' } })
  if ('brows' in face) group.createSvg('path', { cls: 'op-brows', attr: { d: face.brows } })
  group.createSvg('path', { cls: 'op-eyes', attr: { d: face.eyes } })
  group.createSvg('path', { cls: 'op-mouth', attr: { d: face.mouth } })
  return face
}
