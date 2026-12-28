// O que mudou de um resumo para outro, linha por linha, para o relato do CEO: ele já leu o
// anterior, e mandar tudo de novo a cada mensagem do dono gasta o limite à toa.

/** Acima disto a comparação ficaria lenta, e uma mudança desse tamanho vai melhor inteira. */
const MAX_LINES = 1500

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
  if (a.length > MAX_LINES || b.length > MAX_LINES) return null

  // Maior sequência de linhas em comum: common[i][j] vale para o fim dos dois textos.
  const common = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i][j] =
        a[i] === b[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1])
    }
  }

  const out: string[] = []
  let heading = ''
  let shown = ''
  const push = (what: 'entrou' | 'saiu', line: string): void => {
    if (heading !== shown && !HEADING.test(line)) out.push(heading)
    shown = heading
    out.push(`${what}: ${line}`)
  }
  let [i, j] = [0, 0]
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      if (HEADING.test(b[j])) heading = b[j]
      i++
      j++
    } else if (j >= b.length || (i < a.length && common[i + 1][j] >= common[i][j + 1])) {
      push('saiu', a[i++])
    } else {
      push('entrou', b[j])
      // O título novo já apareceu como linha que entrou: não se repete embaixo dele.
      if (HEADING.test(b[j])) heading = shown = b[j]
      j++
    }
  }
  const text = out.join('\n')
  return text.length < after.length ? text : null
}
