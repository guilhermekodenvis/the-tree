// O que mudou de um resumo para outro, linha por linha, para o relato do CEO: ele já leu o
// anterior, e mandar tudo de novo a cada mensagem do dono gasta o limite à toa.

import { diffLines } from '../../shared/lines'

const HEADING = /^#{1,6}\s/

/**
 * As linhas que entraram e saíram, cada grupo embaixo do título da seção em que está.
 * '' = nada mudou (espaço e linha vazia não contam); null = compensa mandar o texto inteiro.
 */
export function summaryDiff(before: string, after: string): string | null {
  const split = (text: string): string[] =>
    text
      .split(/\r\n|\r|\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line !== '')
  const [a, b] = [split(before), split(after)]
  const lines = diffLines(a, b)
  if (!lines) return null

  const out: string[] = []
  let heading = ''
  let shown = ''
  const push = (what: 'entrou' | 'saiu', line: string): void => {
    if (heading !== shown && !HEADING.test(line)) out.push(heading)
    shown = heading
    out.push(`${what}: ${line}`)
  }
  for (const { kind, text } of lines) {
    if (kind === 'same') {
      if (HEADING.test(text)) heading = text
      continue
    }
    push(kind === 'out' ? 'saiu' : 'entrou', text)
    // O título novo já apareceu como linha que entrou: não se repete embaixo dele.
    if (kind === 'in' && HEADING.test(text)) heading = shown = text
  }
  const text = out.join('\n')
  return text.length < after.length ? text : null
}
