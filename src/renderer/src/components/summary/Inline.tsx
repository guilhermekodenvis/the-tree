// Texto dentro de um bloco do painel: só negrito, itálico, riscado, código e link (S9).
// Nada aqui interpreta HTML nem carrega imagem: tudo vira texto do React. Links abrem no
// navegador do sistema, só http e https, com clique.
import { memo, type ReactNode } from 'react'
import { visible } from './edits'

/** Marcas dentro de marcas: passou disso, sai como foi escrito. */
const MAX_DEPTH = 6
const WEB = /https?:\/\/[^\s<>"'`]+/iy
const MARKS = ['**', '__', '~~', '*', '_'] as const

function webAddress(url: string): string | null {
  try {
    const { protocol, href } = new URL(url)
    return protocol === 'https:' || protocol === 'http:' ? href : null
  } catch {
    return null
  }
}

const wordAt = (text: string, at: number): boolean => /[\p{L}\p{N}]/u.test(text[at] ?? '')

/** Um link maior que isto não é link: a busca não pode varrer o texto inteiro a cada "[". */
const MAX_LINK = 4000

/** Fim de "[...]" a partir do colchete que abre, contando os de dentro. */
function closing(text: string, at: number, open: string, close: string): number {
  let depth = 0
  for (let i = at; i < text.length && i < at + MAX_LINK; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === open) depth++
    else if (text[i] === close && --depth === 0) return i
  }
  return -1
}

function parse(text: string, depth: number, insideLink: boolean): ReactNode[] {
  const out: ReactNode[] = []
  let plain = ''
  /** Marcas que não fecham mais daqui para a frente: evita procurar de novo a cada uma. */
  const dead = new Set<string>()
  let key = 0
  const flush = (): void => {
    if (plain) out.push(plain)
    plain = ''
  }
  const put = (node: ReactNode): void => {
    flush()
    out.push(node)
  }
  const link = (url: string, label: ReactNode): void =>
    put(
      <a key={key++} href={url} title={url} target="_blank" rel="noreferrer">
        {label}
      </a>
    )

  let i = 0
  while (i < text.length) {
    const char = text[i]

    if (char === '\\' && /[!-/:-@[-`{-~]/.test(text[i + 1] ?? '')) {
      plain += text[i + 1]
      i += 2
      continue
    }

    if (char === '`') {
      const run = /^`+/.exec(text.slice(i, i + 64))?.[0] ?? '`'
      let end = dead.has(run) ? -1 : text.indexOf(run, i + run.length)
      while (end !== -1 && text[end + run.length] === '`') {
        // Uma sequência maior não fecha esta: pula ela inteira.
        let next = end + run.length
        while (text[next] === '`') next++
        end = text.indexOf(run, next)
      }
      if (end === -1) {
        dead.add(run)
        plain += run
        i += run.length
        continue
      }
      const code = text.slice(i + run.length, end)
      put(<code key={key++}>{/^ .*\S.* $/s.test(code) ? code.slice(1, -1) : code}</code>)
      i = end + run.length
      continue
    }

    const image = char === '!' && text[i + 1] === '['
    if (image || char === '[') {
      const open = image ? i + 1 : i
      const end = closing(text, open, '[', ']')
      const stop = end !== -1 && text[end + 1] === '(' ? closing(text, end + 1, '(', ')') : -1
      if (stop !== -1) {
        const label = text.slice(open + 1, end)
        const target = text.slice(end + 2, stop).trim()
        const url = target.replace(/\s+["'(][\s\S]*$/, '').replace(/^<([\s\S]*)>$/, '$1')
        if (image) {
          put(`[imagem: ${label || url}]`)
          i = stop + 1
          continue
        }
        const address = webAddress(url)
        if (address && !insideLink && label) {
          link(address, depth < MAX_DEPTH ? parse(label, depth + 1, true) : label)
          i = stop + 1
          continue
        }
      }
    }

    if (char === 'h' && !insideLink && !wordAt(text, i - 1)) {
      WEB.lastIndex = i
      const found = WEB.exec(text)?.[0]
      if (found) {
        // Pontuação no fim é da frase, não do endereço.
        let address = found.replace(/[.,;:!?*_~]+$/, '')
        while (address.endsWith(')') && !address.includes('(')) address = address.slice(0, -1)
        const url = webAddress(address)
        if (url) {
          link(url, address)
          i += address.length
          continue
        }
      }
    }

    const mark = MARKS.find((m) => text.startsWith(m, i))
    if (mark && depth < MAX_DEPTH) {
      const inner = i + mark.length
      const word = mark[0] === '_'
      const opens = /\S/.test(text[inner] ?? '') && !(word && wordAt(text, i - 1))
      let end = -1
      if (opens && !dead.has(mark)) {
        end = text.indexOf(mark, inner + 1)
        while (end !== -1) {
          const after: number = end + mark.length
          const single = mark.length === 1 && (text[after] === mark || text[end - 1] === mark)
          if (/\S/.test(text[end - 1]) && !single && !(word && wordAt(text, after))) break
          end = text.indexOf(mark, after)
        }
        if (end === -1) dead.add(mark)
        // "***x***": o asterisco de dentro fecha antes.
        else while (mark.length === 2 && text[end + 2] === mark[0]) end++
      }
      if (end !== -1) {
        const content = parse(text.slice(inner, end), depth + 1, insideLink)
        put(
          mark === '~~' ? (
            <s key={key++}>{content}</s>
          ) : mark.length === 2 ? (
            <strong key={key++}>{content}</strong>
          ) : (
            <em key={key++}>{content}</em>
          )
        )
        i = end + mark.length
        continue
      }
      plain += mark
      i += mark.length
      continue
    }

    plain += char
    i++
  }
  flush()
  return out
}

export const Inline = memo(function Inline({ text }: { text: string }) {
  return <>{parse(visible(text), 0, false)}</>
})
