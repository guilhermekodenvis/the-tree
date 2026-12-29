// Pesquisa nas conversas de um projeto. Roda só no computador, e só a tela chama: nenhuma
// ferramenta de agente pesquisa. O termo não é guardado.
//
// Entram o nome da conversa, o que o dono escreveu e as respostas do agente. O resto fica de
// fora por construção (nada além destes dois tipos de item é lido): cartões e respostas a
// perguntas, que podem ser secretas, uso de ferramenta, notas e mensagens de outros agentes.
import { readFile, stat } from 'node:fs/promises'
import { agentName, isKnownAgent } from '../../shared/agents'
import {
  find,
  fold,
  marked,
  SEARCH_HITS,
  SEARCH_MIN,
  type SearchHit,
  type SearchPage
} from '../../shared/search'
import type { ConversationRecord } from '../../shared/types'
import * as history from './history'

interface Entry {
  itemId: string
  kind: 'user' | 'assistant'
  text: string
  folded: string
}

interface Indexed {
  id: string
  name: string
  agent: string
  updatedAt: number
  entries: Entry[]
}

/** Texto já pronto de projetos fechados, enquanto a pesquisa está em uso. */
const ready = new Map<string, { at: number; conversations: Indexed[]; failed: number }>()
/** Depois deste tempo sem pesquisar, a memória é solta. */
const IDLE_MS = 2 * 60 * 1000
let release: NodeJS.Timeout | null = null

function prepare(record: ConversationRecord): Indexed {
  const entries: Entry[] = []
  for (const item of record.items) {
    if (item.kind !== 'user' && item.kind !== 'assistant') continue
    // Escrita por outro agente: não é do dono nem resposta desta conversa.
    if (item.kind === 'user' && (item.from || item.byApp)) continue
    if (!item.text) continue
    entries.push({ itemId: item.id, kind: item.kind, text: item.text, folded: fold(item.text) })
  }
  const { id, name, updatedAt } = record
  return { id, name, agent: agentName(record.agent), updatedAt, entries }
}

function prepareAll(records: ConversationRecord[]): { conversations: Indexed[]; failed: number } {
  const conversations: Indexed[] = []
  let failed = 0
  for (const record of records) {
    // Conversa com o Gemini, que saiu do app: não aparece em lugar nenhum.
    if (record && !isKnownAgent(record.agent)) continue
    try {
      conversations.push(prepare(record))
    } catch {
      failed++
    }
  }
  return { conversations, failed }
}

/**
 * As conversas do projeto. As de um projeto aberto já estão na memória e valem por cima do
 * disco; as de um fechado são lidas à parte, sem ocupar o lugar das abertas.
 */
async function indexed(projectId: string): Promise<{ conversations: Indexed[]; failed: number }> {
  const open = history.loaded(projectId)
  if (open) return prepareAll(open)
  const file = history.fileOf(projectId)
  const at = await stat(file).then(
    (info) => info.mtimeMs,
    (err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null
      throw err
    }
  )
  if (at === null) return { conversations: [], failed: 0 }
  const known = ready.get(projectId)
  if (known?.at === at) return known
  const { conversations } = history.migrate(JSON.parse(await readFile(file, 'utf8')))
  const made = prepareAll(conversations)
  ready.set(projectId, { at, ...made })
  return made
}

export async function search(projectId: string, value: unknown): Promise<SearchPage> {
  const term = typeof value === 'string' ? fold(value.trim()) : ''
  if (term.length < SEARCH_MIN) return { results: [], failed: 0 }
  if (release) clearTimeout(release)
  release = setTimeout(() => ready.clear(), IDLE_MS)
  release.unref()

  const { conversations, failed } = await indexed(projectId)
  const page: SearchPage = { results: [], failed }
  for (const c of conversations) {
    const inName = find(c.name, fold(c.name), term)
    const hits: SearchHit[] = []
    let total = 0
    // Do fim para o começo: o mais recente costuma ser o que se procura.
    for (let i = c.entries.length - 1; i >= 0; i--) {
      const entry = c.entries[i]
      if (!entry.folded.includes(term)) continue
      total++
      if (hits.length === SEARCH_HITS) continue
      const range = find(entry.text, entry.folded, term)
      if (range) hits.push({ itemId: entry.itemId, kind: entry.kind, ...marked(entry.text, range) })
    }
    if (!inName && total === 0) continue
    page.results.push({
      projectId,
      conversationId: c.id,
      name: c.name,
      nameMatch: inName && marked(c.name, inName, true),
      agent: c.agent,
      updatedAt: c.updatedAt,
      hits,
      more: total - hits.length
    })
  }
  return page
}
