// Transforma o que o dono digitou na caixa em uma troca de um pedaço do Markdown. Regra de
// todas: o que ele não tocou continua igual, letra por letra, e o que ele digitou nunca
// quebra a lista, a tabela ou o bloco em volta.
import type { SummaryChange } from '../../../../shared/summary'
import { cut, type Item, type Row, type Span } from './parse'

/** Troca de um pedaço do texto. */
export interface Edit extends Span {
  text: string
  /** Apaga em vez de mudar: a tela diz "Apagado". */
  removed?: boolean
}

const lineStart = (text: string, at: number): number =>
  at <= 0 ? 0 : text.lastIndexOf('\n', at - 1) + 1

export const applyEdit = (text: string, edit: Edit): string =>
  text.slice(0, edit.start) + edit.text + text.slice(edit.end)

/** As linhas inteiras em volta da troca, antes e depois: é o que se procura na versão da IA. */
export function changeOf(text: string, edit: Edit): SummaryChange {
  const lineEnd = (at: number): number => {
    const next = text.indexOf('\n', at)
    return next === -1 ? text.length : next
  }
  let from = lineStart(text, edit.start)
  // Linha vazia não serve de referência: sobe até uma escrita.
  while (from > 0 && !text.slice(from, lineEnd(edit.end)).trim()) from = lineStart(text, from - 1)
  const whole = edit.end > edit.start && text[edit.end - 1] === '\n'
  const until = whole ? edit.end : lineEnd(edit.end)
  return {
    before: text.slice(from, until),
    after: text.slice(from, edit.start) + edit.text + text.slice(edit.end, until)
  }
}

/** Uma linha só (rótulo, nome da seção, valor de um número). */
const oneLine = (value: string): string => value.replace(/\s*\n\s*/g, ' ').trim()

const spaced = (text: string, at: number, value: string): string =>
  value && at > 0 && !/\s/.test(text[at - 1]) ? ` ${value}` : value

// ---- Itens de lista ------------------------------------------------------------------------

/** No meio de um item, uma linha que começasse assim viraria outro bloco. */
const STARTS_BLOCK = /^([-*+](?=\s|$)|#{1,6}(?=\s)|>|`{3}|~{3}|\||[-*_](?:\s*[-*_]){2,}\s*$)/
const STARTS_NUMBER = /^(\d{1,9})([.)])(?=\s|$)/

const guard = (line: string): string =>
  STARTS_BLOCK.test(line) ? `\\${line}` : line.replace(STARTS_NUMBER, '$1\\$2')

function unguard(line: string): string {
  if (line.startsWith('\\') && STARTS_BLOCK.test(line.slice(1))) return line.slice(1)
  return line.replace(/^(\d{1,9})\\([.)])(?=\s|$)/, '$1$2')
}

/** O texto de um item como o dono vê: sem o recuo das linhas de continuação. */
export const readItem = (text: string, span: Span): string =>
  cut(text, span)
    .split(/\r?\n/)
    .map((line, index) => (index === 0 ? line : unguard(line.trimStart())))
    .filter((line, index) => index === 0 || line)
    .join('\n')

export function writeItem(value: string, item: { indent: string; marker: string }): string {
  const pad = item.indent + ' '.repeat(item.marker.length + 1)
  return value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => (index === 0 ? line : pad + guard(line)))
    .join('\n')
}

/** Item novo no fim da lista, do mesmo tipo do último; numerada segue a conta. */
export function appendItem(items: Item[], end: number, value: string): Edit {
  const last = items[items.length - 1]
  const number = /^(\d+)([.)])$/.exec(last.marker)
  const marker = number ? `${Number(number[1]) + 1}${number[2]}` : last.marker
  const box = last.checked === null ? '' : '[ ] '
  const text = writeItem(value, { indent: last.indent, marker })
  return { start: end, end, text: `\n${last.indent}${marker} ${box}${text}` }
}

// ---- Tabela ---------------------------------------------------------------------------------

/** Quebra de linha dentro da célula é "<br>", o único jeito que uma tabela Markdown aceita. */
export const readCell = (raw: string): string =>
  raw.replace(/<br\s*\/?>/gi, '\n').replace(/\\\|/g, '|')

export const writeCell = (value: string): string =>
  value
    .trim()
    .replace(/(\\*)\|/g, (_all, slashes: string) =>
      // Com um número ímpar de barras antes, o "|" já está protegido.
      slashes.length % 2 === 1 ? `${slashes}|` : `${slashes}\\|`
    )
    .replace(/\s*\n\s*/g, '<br>')
    // Uma barra solta no fim protegeria o "|" que fecha a célula.
    .replace(/\\$/, '\\\\')

export function editCell(text: string, row: Row, column: number, value: string): Edit {
  const written = writeCell(value)
  const cell = row.cells[column]
  if (!cell) {
    // A linha tinha menos células do que o cabeçalho.
    const missing = '|  '.repeat(column - row.cells.length)
    const closed = cut(text, row.span).trimEnd().endsWith('|')
    const { end } = row.span
    return { start: end, end, text: `${closed ? '' : ' |'} ${missing}${written} |` }
  }
  if (cell.value.end > cell.value.start && written) return { ...cell.value, text: written }
  // A primeira célula sem "|" na frente sumiria se ficasse vazia.
  const bare = cell.gap.start === row.span.start
  return { ...cell.gap, text: `${bare ? '| ' : ' '}${written}${written ? ' ' : ''}` }
}

export const appendRow = (end: number, indent: string, values: string[]): Edit => ({
  start: end,
  end,
  text: `\n${indent}| ${values.map(writeCell).join(' | ')} |`
})

// ---- Blocos ----------------------------------------------------------------------------------

/** Texto de um bloco cercado, sem o recuo que ele tem dentro de uma lista. */
export const readFence = (text: string, content: Span, indent: string): string =>
  indent
    ? cut(text, content)
        .split('\n')
        .map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line.trimStart()))
        .join('\n')
    : cut(text, content)

export function writeFence(
  text: string,
  block: { span: Span; content: Span; fence: string; indent: string; open: boolean },
  value: string
): Edit {
  const { indent, fence, content, open } = block
  const body = value
    .split('\n')
    .map((line) => (line ? indent + line : line))
    .join('\n')
  // Se o texto traz as mesmas crases, a cerca de fora precisa de mais uma que ele.
  const run = new RegExp(`^\\s*(\\${fence[0]}{${fence.length},})`, 'gm')
  const longest = Math.max(0, ...[...value.matchAll(run)].map((match) => match[1].length))
  const head = text.slice(block.span.start, content.start).replace(/\r?\n$/, '')
  if (longest === 0 && !open && content.end > content.start) return { ...content, text: body }
  const around = fence[0].repeat(Math.max(longest + 1, fence.length))
  return {
    ...block.span,
    text: `${head.replace(fence, around)}\n${body}\n${indent}${around}`
  }
}

/** Texto de uma citação, sem os sinais de maior das linhas seguintes. */
export const readQuote = (text: string, body: Span): string =>
  cut(text, body)
    .split(/\r?\n/)
    .map((line, index) => (index === 0 ? line : line.replace(/^ {0,3}> ?/, '')))
    .join('\n')

export const writeQuote = (text: string, body: Span, value: string): Edit => ({
  ...body,
  text: spaced(text, body.start, value.trim().split('\n').join('\n> '))
})

/** Parágrafo: vale o que o dono escreveu, menos uma cerca aberta, que engoliria o resto. */
export function writeText(value: string): string {
  let open: { mark: string; line: number } | null = null
  const lines = value.trim().split('\n')
  lines.forEach((line, index) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (!mark) return
    if (!open) open = { mark, line: index }
    else if (mark[0] === open.mark[0] && mark.length >= open.mark.length && line.trim() === mark) {
      open = null
    }
  })
  const loose = open as { line: number } | null
  if (loose) lines[loose.line] = `\\${lines[loose.line].trimStart()}`
  return lines.join('\n')
}

export const writeLine = (text: string, span: Span, value: string): Edit => ({
  ...span,
  text: spaced(text, span.start, oneLine(value))
})

/** Valor de um campo: igual a um item, mas vazio é um valor possível. */
export const writeValue = (
  text: string,
  span: Span,
  value: string,
  item: { indent: string; marker: string }
): Edit => {
  // O valor apagado deixou o espaço que vem depois do rótulo: aproveita, em vez de somar outro.
  const skip = span.start === span.end && text[span.start] === ' ' ? 1 : 0
  const start = span.start + skip
  return { start, end: span.end + skip, text: spaced(text, start, writeItem(value, item)) }
}

/** Apaga linhas inteiras, com a quebra delas e sem deixar duas linhas vazias seguidas. */
export function removeLines(text: string, span: Span): Edit {
  const start = lineStart(text, span.start)
  const next = text.indexOf('\n', span.end)
  let end = next === -1 ? text.length : next + 1
  const blankBefore = start === 0 || /\n\r?\n$/.test(text.slice(Math.max(0, start - 3), start))
  if (blankBefore) {
    for (;;) {
      const stop = text.indexOf('\n', end)
      if (stop === -1 || text.slice(end, stop).trim()) break
      end = stop + 1
    }
  }
  return { start, end, text: '', removed: true }
}

// ---- Copiar -----------------------------------------------------------------------------------

/**
 * Caracteres que não se veem na tela (largura zero, inversão de direção, controles). Saem
 * do que é mostrado e do que é copiado: o dono não leva o que não pode ver (S9c). O que
 * une dois emojis fica, senão o desenho se parte.
 */
const INVISIBLE =
  /(?<!\p{Extended_Pictographic}\uFE0F?)\u200D|[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B\u200C\u200E\u200F\u2028-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\uFFF0-\uFFFB]|[\u{E0000}-\u{E0FFF}]|\u{1D173}|\u{1D174}/gu

export const visible = (text: string): string => text.replace(/\r\n/g, '\n').replace(INVISIBLE, '')
