// Regras do resumo em tempo real que valem nos dois processos: o tamanho máximo e como a
// mudança do dono é levada para uma versão nova que a IA escreveu ao mesmo tempo.

/** Tamanho máximo do resumo. Passou disso, a gravação é recusada (nunca cortada). */
export const SUMMARY_MAX = 50_000

export const SUMMARY_TOO_BIG =
  'O resumo passou do tamanho máximo. Apague algo antes de acrescentar.'

/** Linhas inteiras do resumo antes e depois de uma mudança do dono. */
export interface SummaryChange {
  before: string
  after: string
}

/** Uma edição do dono, como a tela a manda gravar. */
export interface SummaryEdit {
  /** O resumo que estava na tela quando ele editou. */
  base: string
  /** O resumo inteiro depois da edição. */
  text: string
  /** Só o trecho que mudou; null = ele mexeu no texto inteiro. */
  change: SummaryChange | null
  /** Esta edição desfaz a anterior. */
  undo?: boolean
}

/** Onde o trecho aparece ocupando linhas inteiras; null se não for exatamente uma vez. */
function findOnce(text: string, lines: string): number | null {
  if (!lines.trim()) return null
  let found: number | null = null
  for (let at = text.indexOf(lines); at !== -1; at = text.indexOf(lines, at + 1)) {
    const end = at + lines.length
    const startsLine = at === 0 || text[at - 1] === '\n'
    const endsLine = end === text.length || text[end] === '\n' || lines.endsWith('\n')
    if (!startsLine || !endsLine) continue
    if (found !== null) return null
    found = at
  }
  return found
}

/**
 * Leva as mudanças do dono para outra versão do resumo. Uma mudança só cabe se o trecho
 * original estiver lá igual e uma única vez; se uma não couber, nenhuma vale (null).
 */
export function applyChanges(text: string, changes: (SummaryChange | null)[]): string | null {
  let next = text
  for (const change of changes) {
    if (!change) return null
    // O último trecho do texto pode não ter a quebra de linha que o original tinha.
    const closed = change.before.endsWith('\n') && !next.endsWith('\n')
    const from = closed ? `${next}\n` : next
    const at = findOnce(from, change.before)
    if (at === null) return null
    next = from.slice(0, at) + change.after + from.slice(at + change.before.length)
    if (closed && next.endsWith('\n')) next = next.slice(0, -1)
  }
  return next
}
