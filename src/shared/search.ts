// Pesquisa de conversas: o que o processo principal devolve e como o texto é comparado
// (sem diferença de maiúscula nem de acento).

/** Com menos letras que isto a pesquisa não começa. */
export const SEARCH_MIN = 2
/** Trechos mostrados por conversa; o resto vira "mais {n} nesta conversa". */
export const SEARCH_HITS = 3

/** Um pedaço de texto com o termo achado no meio. */
export interface Marked {
  before: string
  match: string
  after: string
}

export interface SearchHit extends Marked {
  /** Mensagem onde está, para a conversa abrir nela. */
  itemId: string
  kind: 'user' | 'assistant'
}

export interface SearchResult {
  projectId: string
  conversationId: string
  name: string
  /** O termo dentro do nome; null = só o texto bateu. */
  nameMatch: Marked | null
  /** Nome da IA da conversa ("Claude"). */
  agent: string
  updatedAt: number
  hits: SearchHit[]
  /** Mensagens com o termo além das de `hits`. */
  more: number
}

/** Resultado de um projeto. */
export interface SearchPage {
  results: SearchResult[]
  /** Conversas que não deram para ler. */
  failed: number
}

/** Texto para comparar: minúsculo e sem acento. */
export const fold = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

/** Onde o termo (já passado por `fold`) está no texto original; null se não está. */
export function find(text: string, folded: string, term: string): { start: number; end: number } | null {
  const at = folded.indexOf(term)
  if (at === -1) return null
  // O texto dobrado pode ter outro tamanho: anda letra a letra até as duas pontas.
  let position = 0
  let start = -1
  let index = 0
  for (const char of text) {
    if (start === -1 && position >= at && fold(char)) start = index
    position += fold(char).length
    index += char.length
    if (position >= at + term.length) {
      // Os acentos soltos que vêm depois pertencem à última letra.
      const rest = /^\p{M}+/u.exec(text.slice(index))
      return { start, end: index + (rest?.[0].length ?? 0) }
    }
  }
  return null
}

const BEFORE = 50
const AFTER = 130

/** Sinais de formatação das respostas, que só atrapalham num trecho solto. */
const plain = (text: string): string => text.replace(/[*`#]+/g, '').replace(/\s+/g, ' ')

/** O trecho em volta do termo, numa linha só. `whole` = sem cortar (nomes). */
export function marked(text: string, range: { start: number; end: number }, whole = false): Marked {
  const match = text.slice(range.start, range.end)
  const before = text.slice(0, range.start)
  const after = text.slice(range.end)
  if (whole) return { before, match, after }
  const from = Math.max(0, before.length - BEFORE)
  // Começa numa palavra inteira, se houver um espaço por perto.
  const cut = from === 0 ? 0 : from + Math.max(0, before.slice(from).search(/\s/))
  return {
    before: (cut > 0 ? '…' : '') + plain(before.slice(cut)).replace(/^ /, ''),
    match: match.replace(/\s+/g, ' '),
    after: plain(after.slice(0, AFTER)) + (after.length > AFTER ? '…' : '')
  }
}
