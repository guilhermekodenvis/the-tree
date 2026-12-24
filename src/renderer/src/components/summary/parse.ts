// Lê o Markdown do resumo e separa as peças que o painel desenha. Cada peça guarda onde
// ela está no texto original (posições), porque a edição troca só aquele pedaço e o resto
// tem de continuar igual, letra por letra. Por isso não usamos a leitura do chat, que
// transforma o texto em tela e perde a posição de cada parte.
//
// A lista de blocos é fechada (S9b): o que não for um deles sai como texto.

export interface Span {
  start: number
  end: number
}

export interface BeforeAfter {
  topic: string | null
  before: Span
  after: Span
  reason: Span | null
}

export interface Item {
  /** As linhas do item e dos subitens. */
  span: Span
  /** O texto do item, sem o marcador e sem os subitens. */
  own: Span
  indent: string
  marker: string
  /** Caixa de marcar: feita ou não; null = item sem caixa. */
  checked: boolean | null
  /** Posição do caractere dentro da caixa. */
  checkAt: number
  field: { label: string; value: Span } | null
  change: BeforeAfter | null
  children: Item[]
}

export interface Row {
  span: Span
  /** Cada célula: `gap` é tudo entre os dois "|" e `value`, só o texto. */
  cells: { gap: Span; value: Span }[]
}

export type Block =
  | { type: 'heading'; span: Span; level: number; text: Span }
  | { type: 'text'; span: Span }
  | { type: 'field'; span: Span; label: string; value: Span }
  | { type: 'list'; span: Span; items: Item[] }
  | { type: 'table'; span: Span; header: Row; rows: Row[]; indent: string }
  | {
      type: 'fence'
      span: Span
      name: string
      title: string
      content: Span
      fence: string
      indent: string
      /** Falta a linha que fecha o bloco. */
      open: boolean
    }
  | { type: 'quote'; span: Span; tone: 'warning' | 'danger' | null; body: Span }
  | { type: 'rule'; span: Span }

export interface Section {
  /** O título; null = o que vem antes da primeira seção. */
  heading: Extract<Block, { type: 'heading' }> | null
  span: Span
  blocks: Block[]
}

export interface Panel {
  title: Extract<Block, { type: 'heading' }> | null
  sections: Section[]
}

interface Line extends Span {
  text: string
  /** O que decide o tipo da linha: o texto dela, ou só uma letra se ela for longa demais. */
  look: string
}

/** Linha maior que isto é sempre texto: um agente pode ter escrito uma só para travar o painel. */
const MAX_LINE = 2000

const MARKER = /^(\s*)([-*+]|\d{1,9}[.)])(?:(\s+)(.*)|\s*)$/
const HEADING = /^( {0,3}(#{1,6})\s+)(.*)$/
/** O resto da linha numa parte só: separar nome e título aqui faria a busca voltar demais. */
const FENCE = /^(\s*)(`{3,}|~{3,})([^`]*)$/
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
const QUOTE = /^ {0,3}> ?/
const FIELD = /^\*\*([^*\n]+?):\*\*(\s*)/
const CHECK = /^\[([ xX])\](\s+|$)/

const width = (space: string): number => space.replace(/\t/g, '    ').length

function linesOf(text: string): Line[] {
  const lines: Line[] = []
  let start = 0
  while (start <= text.length) {
    const at = text.indexOf('\n', start)
    const stop = at === -1 ? text.length : at
    const end = stop > start && text[stop - 1] === '\r' ? stop - 1 : stop
    const line = text.slice(start, end)
    lines.push({ start, end, text: line, look: line.length > MAX_LINE ? 'x' : line })
    if (at === -1) break
    start = at + 1
  }
  return lines
}

/** "Título ##" também é um título: os sinais do fim não fazem parte do nome. */
function headingText(raw: string): string {
  const text = raw.trimEnd()
  const bare = text.replace(/#+$/, '')
  return bare !== text && (!bare || /\s$/.test(bare)) ? bare.trimEnd() : text
}

/** Trecho sem os espaços das pontas. */
function trimmed(text: string, start: number, end: number): Span {
  while (start < end && /\s/.test(text[start])) start++
  while (end > start && /\s/.test(text[end - 1])) end--
  return { start, end }
}

export const cut = (text: string, span: Span): string => text.slice(span.start, span.end)

// ---- Peças de um item --------------------------------------------------------------------

/** "~~antes~~ → agora. Motivo: porquê", com um "**Assunto:**" opcional na frente. */
function beforeAfter(text: string, own: Span): BeforeAfter | null {
  const source = cut(text, own)
  const start = /^(?:\*\*([^*\n]+?):?\*\*:?\s*)?~~([\s\S]*?)~~\s*(?:→|->)[ \t]*/.exec(source)
  if (!start) return null
  const beforeAt = own.start + source.indexOf('~~') + 2
  const afterAt = own.start + start[0].length
  const rest = source.slice(start[0].length)
  const why = /(?:\.\s*|\s|^)Motivo:\s*/.exec(rest)
  return {
    topic: start[1] ?? null,
    before: { start: beforeAt, end: beforeAt + start[2].length },
    after: trimmed(text, afterAt, afterAt + (why ? why.index : rest.length)),
    reason: why ? { start: afterAt + why.index + why[0].length, end: own.end } : null
  }
}

function fieldOf(text: string, own: Span): Item['field'] {
  const match = FIELD.exec(cut(text, own))
  if (!match) return null
  return { label: match[1], value: { start: own.start + match[0].length, end: own.end } }
}

// ---- Tabela ------------------------------------------------------------------------------

function rowOf(line: Line): Row {
  const { text } = line
  const bars: number[] = []
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === '|') bars.push(i)
  }
  const first = text.search(/\S/)
  let last = text.length
  while (last > 0 && /\s/.test(text[last - 1])) last--
  const edges = [...bars]
  if (edges[0] !== first) edges.unshift(-1)
  if (edges[edges.length - 1] !== last - 1 || edges.length === 1) edges.push(text.length)
  const cells: Row['cells'] = []
  for (let i = 0; i + 1 < edges.length; i++) {
    const gap = { start: edges[i] + 1, end: edges[i + 1] }
    const value = trimmed(text, gap.start, gap.end)
    cells.push({
      gap: { start: line.start + gap.start, end: line.start + gap.end },
      value: { start: line.start + value.start, end: line.start + value.end }
    })
  }
  return { span: { start: line.start, end: line.end }, cells }
}

// ---- Blocos ------------------------------------------------------------------------------

export function parseBlocks(text: string): Block[] {
  const lines = linesOf(text)
  const blocks: Block[] = []
  let i = 0

  const isTable = (at: number): boolean =>
    lines[at].look.includes('|') &&
    lines[at + 1] !== undefined &&
    lines[at + 1].look.includes('-') &&
    lines[at + 1].look.includes('|') &&
    DIVIDER.test(lines[at + 1].look)
  const isMarker = (at: number): boolean =>
    MARKER.test(lines[at].look) && !RULE.test(lines[at].look)
  /** A linha começa algo que não é continuação de parágrafo nem de item. */
  const breaks = (at: number): boolean => {
    const line = lines[at].look
    return (
      HEADING.test(line) || FENCE.test(line) || RULE.test(line) || QUOTE.test(line) || isTable(at)
    )
  }

  while (i < lines.length) {
    const line = lines[i]
    if (!line.text.trim()) {
      i++
      continue
    }

    const heading = HEADING.exec(line.look)
    if (heading) {
      const start = line.start + heading[1].length
      blocks.push({
        type: 'heading',
        span: { start: line.start, end: line.end },
        level: heading[2].length,
        text: { start, end: start + headingText(heading[3]).length }
      })
      i++
      continue
    }

    const fence = FENCE.exec(line.look)
    if (fence) {
      const [, indent, mark, rest] = fence
      const label = rest.trim()
      const name = /^\S*/.exec(label)?.[0] ?? ''
      const closes = new RegExp(`^\\s*\\${mark[0]}{${mark.length},}\\s*$`)
      let last = i + 1
      while (last < lines.length && !closes.test(lines[last].look)) last++
      const open = last >= lines.length
      const from = i + 1 < lines.length ? lines[i + 1].start : line.end
      const until = last > i + 1 ? lines[last - 1].end : from
      blocks.push({
        type: 'fence',
        span: { start: line.start, end: open ? text.length : lines[last].end },
        name,
        title: label.slice(name.length).trim(),
        content: { start: from, end: until },
        fence: mark,
        indent,
        open
      })
      i = last + 1
      continue
    }

    if (RULE.test(line.look)) {
      blocks.push({ type: 'rule', span: { start: line.start, end: line.end } })
      i++
      continue
    }

    if (QUOTE.test(line.look)) {
      let last = i
      while (
        last + 1 < lines.length &&
        QUOTE.test(lines[last + 1].look) &&
        !/^ {0,3}>\s*\[!/.test(lines[last + 1].look)
      ) {
        last++
      }
      const span = { start: line.start, end: lines[last].end }
      const mark = /^ {0,3}>\s*\[!(AVISO|RISCO)\]/i.exec(line.text)
      let at = line.start + (mark ? mark[0].length : (QUOTE.exec(line.text)?.[0].length ?? 0))
      // "> [!AVISO]" sozinho: o texto começa na linha seguinte.
      if (mark && !text.slice(at, line.end).trim() && last > i) {
        at = lines[i + 1].start + (QUOTE.exec(lines[i + 1].text)?.[0].length ?? 0)
      }
      blocks.push({
        type: 'quote',
        span,
        tone: mark ? (mark[1].toUpperCase() === 'AVISO' ? 'warning' : 'danger') : null,
        body: trimmed(text, at, span.end)
      })
      i = last + 1
      continue
    }

    if (isTable(i)) {
      const rows: Row[] = []
      let last = i + 1
      while (last + 1 < lines.length && lines[last + 1].look.includes('|') && !breaks(last + 1)) {
        last++
        rows.push(rowOf(lines[last]))
      }
      blocks.push({
        type: 'table',
        span: { start: line.start, end: lines[last].end },
        header: rowOf(line),
        rows,
        indent: /^\s*/.exec(line.text)?.[0] ?? ''
      })
      i = last + 1
      continue
    }

    if (isMarker(i)) {
      i = readList(i)
      continue
    }

    i = readParagraph(i)
  }
  return blocks

  function readList(from: number): number {
    const base = width(MARKER.exec(lines[from].text)?.[1] ?? '')
    const ordered = /\d/.test(MARKER.exec(lines[from].text)?.[2] ?? '')
    const roots: Item[] = []
    /** Do mais raso ao mais fundo: quem ainda pode receber subitem. */
    let stack: { item: Item; indent: number }[] = []
    let at = from
    let end = lines[from].end
    let afterBlank = false
    while (at < lines.length) {
      const line = lines[at]
      if (!line.text.trim()) {
        // Linha vazia no meio: a lista segue se o que vem depois ainda é dela.
        let next = at + 1
        while (next < lines.length && !lines[next].text.trim()) next++
        if (next >= lines.length || breaks(next)) break
        const inside = width(/^\s*/.exec(lines[next].text)?.[0] ?? '') > base + 1
        if (!isMarker(next) && !inside) break
        at = next
        afterBlank = true
        continue
      }
      if (breaks(at)) break
      const match = isMarker(at) ? MARKER.exec(line.text) : null
      if (!match) {
        // Continuação: vale para o último item, com subitens ou não.
        const { item } = stack[stack.length - 1]
        item.own = trimmed(text, item.own.start, line.end)
        for (const open of stack) open.item.span.end = line.end
        end = line.end
        at++
        continue
      }
      const [, indent, marker, space = '', content = ''] = match
      const depth = width(indent)
      // Com uma linha vazia no meio, trocar de "-" para "1." começa outra lista.
      if (afterBlank && depth < base + 2 && /\d/.test(marker) !== ordered) break
      afterBlank = false
      stack = stack.filter((open) => open.indent + 2 <= depth)
      const start = line.start + indent.length + marker.length + space.length
      const check = CHECK.exec(content)
      const item: Item = {
        span: { start: line.start, end: line.end },
        own: trimmed(text, start + (check ? check[0].length : 0), line.end),
        indent,
        marker,
        checked: check ? check[1] !== ' ' : null,
        checkAt: check ? start + 1 : -1,
        field: null,
        change: null,
        children: []
      }
      for (const open of stack) open.item.span.end = line.end
      const parent = stack[stack.length - 1]?.item
      if (parent) parent.children.push(item)
      else roots.push(item)
      stack.push({ item, indent: depth })
      end = line.end
      at++
    }
    finish(roots)
    blocks.push({ type: 'list', span: { start: lines[from].start, end }, items: roots })
    return at
  }

  function finish(items: Item[]): void {
    for (const item of items) {
      if (item.checked === null) {
        item.change = beforeAfter(text, item.own)
        if (!item.change && !/\d/.test(item.marker)) item.field = fieldOf(text, item.own)
      }
      finish(item.children)
    }
  }

  function readParagraph(from: number): number {
    let at = from
    // Dentro do parágrafo, cada linha "**Rótulo:** valor" vira um campo.
    let start = from
    const close = (until: number): void => {
      if (until <= start) return
      const span = trimmed(text, lines[start].start, lines[until - 1].end)
      const field = fieldOf(text, span)
      if (field) blocks.push({ type: 'field', span, ...field })
      else blocks.push({ type: 'text', span })
      start = until
    }
    while (at < lines.length && lines[at].text.trim()) {
      if (at > from && (breaks(at) || isMarker(at))) break
      if (at > start && FIELD.test(lines[at].look.trimStart())) close(at)
      at++
    }
    close(at)
    return at
  }
}

/** Junta os blocos em seções. "#" no começo é o título do painel; depois, é uma seção. */
export function parsePanel(text: string): Panel {
  const blocks = parseBlocks(text)
  const first = blocks[0]
  const title = first?.type === 'heading' && first.level === 1 ? first : null
  const sections: Section[] = []
  let current: Section = { heading: null, span: { start: 0, end: 0 }, blocks: [] }
  for (const block of title ? blocks.slice(1) : blocks) {
    if (block.type === 'heading' && block.level <= 2) {
      if (current.heading || current.blocks.length > 0) sections.push(current)
      current = { heading: block, span: { ...block.span }, blocks: [] }
      continue
    }
    if (!current.heading && current.blocks.length === 0) current.span = { ...block.span }
    current.blocks.push(block)
    current.span.end = block.span.end
  }
  if (current.heading || current.blocks.length > 0) sections.push(current)
  // A seção vai até onde a próxima começa: apagar leva também as linhas vazias dela.
  sections.forEach((section, index) => {
    if (section.heading) section.span.end = sections[index + 1]?.span.start ?? text.length
  })
  return { title, sections }
}

// ---- Linhas "Rótulo: valor" dos blocos cercados ----------------------------------------------

export interface DataLine {
  span: Span
  /** null = a linha não tem ": ". */
  label: string | null
  value: Span
}

/** `last`: vale o último ": " da linha (gráfico e progresso), e não o primeiro. */
export function dataLines(text: string, content: Span, last: boolean): DataLine[] {
  return linesOf(cut(text, content))
    .map((line) => trimmed(text, content.start + line.start, content.start + line.end))
    .filter((span) => span.end > span.start)
    .map((span) => {
      const line = cut(text, span)
      const at = last ? line.lastIndexOf(': ') : line.indexOf(': ')
      if (at > 0) {
        const value = trimmed(text, span.start + at + 2, span.end)
        return { span, label: line.slice(0, at).trim(), value }
      }
      // "Rótulo:" sem valor: campo vazio.
      if (line.length > 1 && line.endsWith(':')) {
        return { span, label: line.slice(0, -1).trim(), value: { start: span.end, end: span.end } }
      }
      return { span, label: null, value: span }
    })
}

// ---- Contagem e estado das seções ---------------------------------------------------------

/** Itens da lista, campos e linhas de tabela; qualquer outro bloco conta um. */
export function countItems(section: Section): number {
  return section.blocks.reduce((sum, block) => {
    if (block.type === 'list') return sum + block.items.length
    if (block.type === 'table') return sum + block.rows.length
    return sum + 1
  }, 0)
}

const openTask = (item: Item): boolean => item.checked === false || item.children.some(openTask)

export const hasOpenTask = (section: Section): boolean =>
  section.blocks.some((block) => block.type === 'list' && block.items.some(openTask))
