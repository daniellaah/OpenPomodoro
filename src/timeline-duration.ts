import { t } from './locale.ts'

/** Timeline values share whole minutes. Keep unit glyphs separate for the summary typography. */
export function renderMinutes(value: HTMLElement, minutes: number, sign = '') {
  value.empty()
  const part = (amount: number, unit: string) => {
    const pair = value.createSpan({ cls: 'op-duration-part' })
    pair.appendText(sign + amount)
    pair.createEl('small', { text: unit })
    sign = ''
  }
  if (minutes >= 60) part(Math.floor(minutes / 60), t('h', '小时'))
  if (minutes < 60 || minutes % 60) part(minutes % 60, t('m', '分'))
}

export function compactMinutes(minutes: number) {
  const hours = Math.floor(minutes / 60)
  return (hours ? hours + 'h' : '') + (minutes % 60 || !hours ? minutes % 60 + 'm' : '')
}
