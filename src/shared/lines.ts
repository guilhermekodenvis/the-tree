// O que mudou de um texto para outro, linha por linha.

export interface DiffLine {
  kind: 'same' | 'out' | 'in'
  text: string
}

/** Acima disto (depois de tirar o começo e o fim iguais) a comparação ficaria lenta. */
const MAX_LINES = 1500

/** null = mudou demais para comparar linha a linha. */
export function diffLines(a: string[], b: string[]): DiffLine[] | null {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  ) {
    end++
  }
  const [x, y] = [a.slice(start, a.length - end), b.slice(start, b.length - end)]
  if (x.length > MAX_LINES || y.length > MAX_LINES) return null

  // Maior sequência de linhas em comum: common[i][j] vale para o fim dos dois textos.
  const common = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1))
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      common[i][j] =
        x[i] === y[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1])
    }
  }
  const same = (text: string): DiffLine => ({ kind: 'same', text })
  const out: DiffLine[] = a.slice(0, start).map(same)
  let [i, j] = [0, 0]
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      out.push(same(x[i++]))
      j++
    } else if (j >= y.length || (i < x.length && common[i + 1][j] >= common[i][j + 1])) {
      out.push({ kind: 'out', text: x[i++] })
    } else out.push({ kind: 'in', text: y[j++] })
  }
  return [...out, ...a.slice(a.length - end).map(same)]
}

/** O antes e depois inteiro. Mudou demais: sai tudo o que havia e entra tudo o que ficou. */
export function beforeAfter(before: string, after: string): DiffLine[] {
  const split = (text: string): string[] => (text === '' ? [] : text.split(/\r\n|\r|\n/))
  const [a, b] = [split(before), split(after)]
  return (
    diffLines(a, b) ?? [
      ...a.map((text): DiffLine => ({ kind: 'out', text })),
      ...b.map((text): DiffLine => ({ kind: 'in', text }))
    ]
  )
}
