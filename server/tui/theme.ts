import {
  stripTerminalSequences,
  type EditorTheme,
  type MarkdownTheme,
  type SelectListTheme,
} from '@earendil-works/pi-tui'

const plain = process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== ''
const style = (open: string, close: string) => (text: string) =>
  plain || !text ? text : `\x1b[${open}m${text}\x1b[${close}m`

export const bold = style('1', '22')
export const dim = style('2', '22')
export const italic = style('3', '23')
export const underline = style('4', '24')
export const strike = style('9', '29')
export const red = style('31', '39')
export const green = style('32', '39')
export const yellow = style('33', '39')
export const blue = style('34', '39')
export const cyan = style('36', '39')

export const tint = (color: string | null) => {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color ?? '')
  return hex && process.env.COLORTERM
    ? style(
        `38;2;${hex
          .slice(1)
          .map((part) => parseInt(part, 16))
          .join(';')}`,
        '39',
      )
    : blue
}

export const safe = (text: string) =>
  stripTerminalSequences(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')

export const listTheme: SelectListTheme = {
  selectedPrefix: blue,
  selectedText: bold,
  description: dim,
  scrollInfo: dim,
  noMatch: dim,
}
export const editorTheme: EditorTheme = { borderColor: dim, selectList: listTheme }
export const markdownTheme: MarkdownTheme = {
  heading: bold,
  link: blue,
  linkUrl: dim,
  code: cyan,
  codeBlock: (text) => text,
  codeBlockBorder: dim,
  quote: italic,
  quoteBorder: dim,
  hr: dim,
  listBullet: dim,
  bold,
  italic,
  strikethrough: strike,
  underline,
}
