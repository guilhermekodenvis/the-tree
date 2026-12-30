// Conversas de cada projeto, num arquivo JSON por projeto em <dados do app>/chats.
// O arquivo guarda as conversas na ordem escolhida, com nome, agente e histórico.
// As gravações são agrupadas para não escrever no disco a cada pedaço de texto.
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { agentName } from '../../shared/agents'
import { settleSaved } from '../../shared/chat'
import { powerKey } from '../../shared/integrity'
import { DEFAULT_PRESET, QUICK_PROJECT_ID } from '../../shared/types'
import { closeAll, decided, forget, isOff, offOf, openAll, quietOf, type Power } from '../integrity/seal'
import * as drafts from './drafts'
import type { AgentChangeLog } from './news'
import type {
  AgentId,
  AgentSettings,
  ChatItem,
  ConversationPreset,
  ConversationRecord
} from '../../shared/types'

const SAVE_DELAY_MS = 500

/** O que dá poder numa conversa (S21). */
const powersOf =
  (projectId: string) =>
  (c: ConversationRecord): Power[] => {
    const power = (kind: 'ceo' | 'bypass' | 'instructions' | 'skills', value: unknown): Power => ({
      key: powerKey[kind](projectId, c.id),
      kind,
      value,
      projectId,
      name: c.name,
      ask: kind === 'ceo' || kind === 'bypass'
    })
    return [
      ...(projectId === QUICK_PROJECT_ID ? [] : [power('ceo', c.ceo === true || null)]),
      power('bypass', c.bypass === true || null),
      power('instructions', c.preset?.instructions || null),
      power('skills', c.preset?.skills?.length ? c.preset.skills : null)
    ]
  }

/**
 * O texto fixo mudou por fora: vale o último que o app assinou, porque tirar as proibições seria
 * justamente o que quem mexeu queria. undefined = o app não guardou nenhum.
 */
const lastSigned = <T>(key: string, none: T): T | undefined => {
  const before = offOf(key)?.before
  return before === undefined ? undefined : ((before ?? none) as T)
}

/**
 * Instruções ou skills fixas desligadas sem uma versão assinada para usar no lugar. O agente não
 * recebe nada até o dono conferir; se ele escolheu "Manter desligado", vai sem elas.
 */
export function fixedWithheld(projectId: string, conversationId: string): 'ask' | 'quiet' | null {
  const lost = (['instructions', 'skills'] as const)
    .map((kind) => powerKey[kind](projectId, conversationId))
    .filter((key) => isOff(key) && offOf(key)?.before === undefined)
  if (lost.length === 0) return null
  return lost.every((key) => quietOf(key) !== undefined) ? 'quiet' : 'ask'
}

/** A conversa como ela vale agora: sem o que está desligado até o dono conferir. */
export function effective(projectId: string, c: ConversationRecord): ConversationRecord {
  const off = (kind: 'ceo' | 'bypass' | 'instructions' | 'skills'): boolean =>
    isOff(powerKey[kind](projectId, c.id))
  if (!off('ceo') && !off('bypass') && !off('instructions') && !off('skills')) return c
  const preset = c.preset ?? DEFAULT_PRESET
  return {
    ...c,
    ceo: c.ceo === true && !off('ceo'),
    bypass: c.bypass === true && !off('bypass'),
    ...((c.preset || off('instructions') || off('skills')) && {
      preset: {
        ...preset,
        instructions: off('instructions')
          ? (lastSigned(powerKey.instructions(projectId, c.id), '') ?? '')
          : preset.instructions,
        skills: off('skills')
          ? (lastSigned<string[]>(powerKey.skills(projectId, c.id), []) ?? [])
          : preset.skills
      }
    })
  }
}

/** Um poder da conversa, como está gravado. */
export async function powerOf(
  projectId: string,
  conversationId: string,
  key: string
): Promise<Power | undefined> {
  await load(projectId)
  const found = cached(projectId, conversationId)
  return found && powersOf(projectId)(found).find((p) => p.key === key)
}

/** Grava já, e avisa se não der. */
export const saveNow = (projectId: string): Promise<void> => write(projectId)

interface ProjectChats {
  conversations: ConversationRecord[]
  /** Quem foi criado, mudado ou apagado, para as novidades do CEO. Só o mais recente. */
  changes?: AgentChangeLog[]
}

const MAX_CHANGES = 200

const cache = new Map<string, ProjectChats>()
const timers = new Map<string, NodeJS.Timeout>()

export function fileOf(projectId: string): string {
  // O id é um UUID gerado pelo app; a checagem impede um caminho estranho de escapar da pasta.
  if (!/^[\w-]+$/.test(projectId)) throw new Error(`Id de projeto inválido: ${projectId}`)
  return join(app.getPath('userData'), 'chats', `${projectId}.json`)
}

/**
 * Formato antigo (uma conversa por projeto: { agent, items, resumeId }) vira uma
 * lista com essa conversa só, para nada salvo antes se perder.
 */
export function migrate(parsed: unknown): ProjectChats {
  const data = parsed as Partial<ProjectChats> & Partial<ConversationRecord>
  if (Array.isArray(data.conversations)) {
    const { conversations, changes } = data
    return { conversations, ...(Array.isArray(changes) ? { changes } : {}) }
  }
  if (data.agent && Array.isArray(data.items)) {
    const now = Date.now()
    return {
      conversations: [
        {
          id: randomUUID(),
          agent: data.agent,
          name: agentName(data.agent),
          items: data.items,
          resumeId: data.resumeId,
          createdAt: data.updatedAt ?? now,
          updatedAt: data.updatedAt ?? now
        }
      ]
    }
  }
  return { conversations: [] }
}

/**
 * Leituras em andamento. Quem pede o mesmo projeto no meio de uma espera por ela: com duas
 * leituras ao mesmo tempo, a que terminasse por último poria a versão do disco por cima do
 * que já tinha mudado (a tela e a ferramenta de um agente fazem isso).
 */
const loading = new Map<string, Promise<void>>()

export async function load(projectId: string): Promise<ProjectChats> {
  if (!cache.has(projectId)) {
    let reading = loading.get(projectId)
    if (!reading) {
      const current: Promise<void> = read(projectId, () => loading.get(projectId) === current)
      reading = current
      loading.set(projectId, current)
      const done = (): void => {
        if (loading.get(projectId) === current) loading.delete(projectId)
      }
      current.then(done, done)
    }
    await reading
  }
  return now(projectId)
}

/** O que vale agora. Depois de um `await`, use isto: o que a leitura devolveu pode ter mudado. */
const now = (projectId: string): ProjectChats => cache.get(projectId) ?? { conversations: [] }

/** Lê do disco para a memória, se `wanted` (o projeto pode ter sido removido no meio). */
async function read(projectId: string, wanted: () => boolean): Promise<void> {
  let data: ProjectChats = { conversations: [] }
  let migrated = false
  try {
    const parsed = JSON.parse(await readFile(fileOf(projectId), 'utf8'))
    migrated = !Array.isArray((parsed as Partial<ProjectChats>).conversations)
    data = migrate(parsed)
    data.conversations = openAll(data.conversations, powersOf(projectId))
    // Pedidos de autorização que ficaram sem resposta já não valem: o processo acabou.
    // Uma pergunta preenchida pela metade mostra o que você tinha posto nela (se o arquivo
    // dos rascunhos falhar, a conversa abre do mesmo jeito).
    const partials = await drafts.questions(projectId).catch(() => ({}) as Record<string, never>)
    const settled: [string, string][] = []
    data.conversations = data.conversations.map((c) => {
      for (const id of Object.keys(partials[c.id] ?? {})) {
        if (c.items.some((i) => i.kind === 'question' && i.id === id && i.state === 'pending')) {
          settled.push([c.id, id])
        } else {
          // Já resolvida: o preenchimento não serve mais.
          drafts.saveQuestion(projectId, c.id, id, null).catch(() => undefined)
        }
      }
      return { ...c, items: settleSaved(c.items, partials[c.id]) }
    })
    // O preenchimento passou para o cartão: grava a conversa. O rascunho dele só some na
    // próxima abertura, quando o cartão já estiver no disco.
    if (settled.length > 0) migrated = true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  if (!wanted()) return
  cache.set(projectId, data)
  // Grava logo no formato novo, para a conversa convertida manter o mesmo id.
  if (migrated) scheduleSave(projectId)
}

/** Uma gravação por vez em cada projeto: todas passam pelo mesmo arquivo temporário. */
const writing = new Map<string, Promise<void>>()

function write(projectId: string): Promise<void> {
  const next = (writing.get(projectId) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => writeNow(projectId))
  writing.set(projectId, next)
  return next
}

async function writeNow(projectId: string): Promise<void> {
  const data = cache.get(projectId)
  if (!data) return
  const file = fileOf(projectId)
  await mkdir(join(file, '..'), { recursive: true })
  const temp = `${file}.tmp`
  const { items, done } = closeAll(data.conversations, powersOf(projectId))
  await writeFile(temp, JSON.stringify({ ...data, conversations: items }), 'utf8')
  await rename(temp, file)
  done()
}

function scheduleSave(projectId: string): void {
  if (timers.has(projectId)) return
  timers.set(
    projectId,
    setTimeout(() => {
      timers.delete(projectId)
      write(projectId).catch((err) => console.error('Falha ao salvar conversas:', err))
    }, SAVE_DELAY_MS)
  )
}

function setConversations(projectId: string, conversations: ConversationRecord[]): void {
  cache.set(projectId, { ...cache.get(projectId), conversations })
  scheduleSave(projectId)
}

export function logChange(projectId: string, change: AgentChangeLog): void {
  const data = cache.get(projectId)
  if (!data) return
  const changes = [...(data.changes ?? []), change].slice(-MAX_CHANGES)
  cache.set(projectId, { ...data, changes })
  scheduleSave(projectId)
}

/** Conversas do projeto que já estão na memória; undefined = nada foi lido ainda. */
export const loaded = (projectId: string): ConversationRecord[] | undefined =>
  cache.get(projectId)?.conversations

/**
 * Conversa já carregada na memória, sem esperar o disco. As atualizações durante
 * uma sessão usam isto: com uma leitura assíncrona no meio, duas atualizações
 * seguidas partiriam da mesma versão e uma apagaria a outra.
 */
export function cached(projectId: string, conversationId: string): ConversationRecord | undefined {
  return cache.get(projectId)?.conversations.find((c) => c.id === conversationId)
}

/** Nome atual da conversa, pelo id ou pelo próprio nome (como os agentes a citam). */
export function nameOf(projectId: string, value: string): string | undefined {
  const all = cache.get(projectId)?.conversations ?? []
  const wanted = value.trim().toLowerCase()
  return (all.find((c) => c.id === value) ?? all.find((c) => c.name.toLowerCase() === wanted))?.name
}

export async function get(projectId: string, conversationId: string): Promise<ConversationRecord> {
  await load(projectId)
  const found = cached(projectId, conversationId)
  if (!found) throw new Error('Esta conversa não existe mais.')
  return found
}

export async function items(projectId: string, conversationId: string): Promise<ChatItem[]> {
  return (await get(projectId, conversationId)).items
}

export async function create(
  projectId: string,
  agent: AgentId,
  settings?: Partial<AgentSettings>,
  /** Já nasce assim (criada por um agente); a tela nunca a vê pela metade. */
  born: Partial<ConversationRecord> = {}
): Promise<ConversationRecord> {
  await load(projectId)
  const { conversations } = now(projectId)
  // Nome padrão numerado por agente: "Claude 1", "Claude 2"...
  const base = agentName(agent)
  const used = new Set(conversations.map((c) => c.name))
  let n = conversations.filter((c) => c.agent === agent).length + 1
  while (used.has(`${base} ${n}`)) n++

  const createdAt = Date.now()
  const record: ConversationRecord = {
    id: randomUUID(),
    agent,
    name: `${base} ${n}`,
    items: [],
    ...(settings ? { settings } : {}),
    ...born,
    createdAt,
    updatedAt: createdAt
  }
  setConversations(projectId, [...conversations, record])
  return record
}

/** Altera uma conversa já carregada, de forma síncrona (ver `cached`). */
export function update(
  projectId: string,
  conversationId: string,
  change: (record: ConversationRecord) => ConversationRecord
): void {
  const data = cache.get(projectId)
  if (!data) return
  setConversations(
    projectId,
    data.conversations.map((c) =>
      c.id === conversationId ? { ...change(c), updatedAt: Date.now() } : c
    )
  )
}

export async function renameConversation(
  projectId: string,
  conversationId: string,
  name: string
): Promise<void> {
  const clean = name.trim().slice(0, 80)
  if (!clean) throw new Error('O nome não pode ficar vazio.')
  await get(projectId, conversationId)
  update(projectId, conversationId, (c) => ({ ...c, name: clean }))
}

export async function setBypass(
  projectId: string,
  conversationId: string,
  on: boolean
): Promise<void> {
  await get(projectId, conversationId)
  decided(powerKey.bypass(projectId, conversationId))
  update(projectId, conversationId, (c) => ({ ...c, bypass: on }))
}

/** No máximo um CEO por projeto: a marca passa de uma conversa para a outra de uma vez só. */
export async function setCeo(
  projectId: string,
  conversationId: string,
  on: boolean
): Promise<void> {
  await get(projectId, conversationId)
  const data = cache.get(projectId)
  if (!data) return
  // Escolher um tira a marca dos outros. Tirar a de um não decide nada sobre os outros.
  for (const c of data.conversations) {
    if (on || c.id === conversationId) decided(powerKey.ceo(projectId, c.id))
  }
  setConversations(
    projectId,
    data.conversations.map((c) => {
      const ceo = c.id === conversationId ? on : on ? false : c.ceo === true
      // Quem vira CEO ainda não sabe de nada: a primeira mensagem conta como todos estão.
      return ceo === (c.ceo === true) ? c : { ...c, ceo, briefed: undefined }
    })
  )
}

export async function setSettings(
  projectId: string,
  conversationId: string,
  settings: AgentSettings
): Promise<void> {
  await get(projectId, conversationId)
  update(projectId, conversationId, (c) => ({ ...c, settings }))
}

export async function setPreset(
  projectId: string,
  conversationId: string,
  preset: ConversationPreset
): Promise<void> {
  await get(projectId, conversationId)
  update(projectId, conversationId, (c) => ({ ...c, preset }))
}

export async function setSummary(
  projectId: string,
  conversationId: string,
  summary: NonNullable<ConversationRecord['summary']>
): Promise<void> {
  await get(projectId, conversationId)
  update(projectId, conversationId, (c) => ({ ...c, summary }))
}

/**
 * Como `setSummary`, mas só termina com o arquivo gravado. Se não der, volta ao que era e
 * avisa: a tela mantém aberta a caixa com o que você escreveu.
 */
export async function saveSummary(
  projectId: string,
  conversationId: string,
  summary: NonNullable<ConversationRecord['summary']>
): Promise<void> {
  const before = (await get(projectId, conversationId)).summary
  update(projectId, conversationId, (c) => ({ ...c, summary }))
  try {
    await write(projectId)
  } catch (err) {
    update(projectId, conversationId, (c) => ({ ...c, summary: before }))
    throw err
  }
}

export async function remove(projectId: string, conversationId: string): Promise<void> {
  await load(projectId)
  const { conversations } = now(projectId)
  setConversations(
    projectId,
    conversations.filter((c) => c.id !== conversationId)
  )
  forget(conversationId)
}

export async function reorder(projectId: string, ids: string[]): Promise<void> {
  await load(projectId)
  const { conversations } = now(projectId)
  const position = new Map(ids.map((id, index) => [id, index]))
  // Conversas que não vieram na lista (não deveria acontecer) vão para o fim.
  const sorted = [...conversations].sort(
    (a, b) => (position.get(a.id) ?? Infinity) - (position.get(b.id) ?? Infinity)
  )
  setConversations(projectId, sorted)
}

/** Apaga o arquivo do projeto inteiro. */
export async function removeProject(projectId: string): Promise<void> {
  clearTimeout(timers.get(projectId))
  timers.delete(projectId)
  cache.delete(projectId)
  loading.delete(projectId)
  await rm(fileOf(projectId), { force: true })
  if (projectId !== QUICK_PROJECT_ID) forget(projectId)
}

/** Grava já tudo o que estiver pendente (usado ao fechar o app). */
export async function flush(): Promise<void> {
  const pending = [...timers.keys()]
  for (const id of pending) clearTimeout(timers.get(id))
  timers.clear()
  await Promise.allSettled(pending.map((id) => write(id)))
}
