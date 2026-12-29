// Textos e valores das automações: as {{expressões}} dentro dos textos e o tipo declarado de
// cada variável. O código em si roda isolado (isolation.ts); aqui só chegam valores prontos.
import type { Cell } from './isolation'

/** Como um valor aparece dentro de um texto. */
export function show(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value, null, 2)
}

/** Troca cada {{expressão}} do texto pelo valor dela. */
export async function render(
  template: string,
  evaluate: (code: string) => ReturnType<Cell['evaluate']>
): Promise<string> {
  let text = ''
  let from = 0
  for (const match of template.matchAll(/\{\{([\s\S]+?)\}\}/g)) {
    text += template.slice(from, match.index) + show(await evaluate(match[1]))
    from = match.index + match[0].length
  }
  return text + template.slice(from)
}

/** Confere (e ajusta) o valor para o tipo declarado da variável. */
export function coerce(value: unknown, type: string, what: string): unknown {
  switch (type) {
    case 'text':
      return show(value)
    case 'number': {
      const n = typeof value === 'number' ? value : Number(String(value).trim().replace(',', '.'))
      if (!Number.isFinite(n)) throw new Error(`${what} deveria ser um número, mas veio: ${show(value).slice(0, 120)}`)
      return n
    }
    case 'boolean':
      if (typeof value === 'boolean') return value
      if (/^(true|sim|yes)$/i.test(String(value).trim())) return true
      if (/^(false|não|nao|no)$/i.test(String(value).trim())) return false
      throw new Error(`${what} deveria ser sim/não, mas veio: ${show(value).slice(0, 120)}`)
    case 'list':
      if (!Array.isArray(value)) throw new Error(`${what} deveria ser uma lista, mas veio: ${show(value).slice(0, 120)}`)
      return value
    case 'object':
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`${what} deveria ser um objeto, mas veio: ${show(value).slice(0, 120)}`)
      }
      return value
    default:
      return value
  }
}
