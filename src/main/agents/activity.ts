// O que cada conversa está fazendo e o que você ainda não viu dela: alimenta os sinais da
// tela e os avisos do Windows.
//
// "Trabalhando" e "aguardando você" só existem com o agente rodando, então ficam na memória.
// "Resposta nova" e "parou com erro" precisam sobreviver a reabrir o app: ficam em
// <dados>/unseen.json, um arquivo pequeno à parte. No arquivo da conversa, a aba de um
// projeto teria de carregar o histórico inteiro dele só para mostrar um ponto.
import { app } from 'electron'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ConversationActivity, ConversationWait } from '../../shared/activity'

/** Onde a conversa está (e para onde o clique no aviso leva). */
export interface ConversationTarget {
  projectId: string
  conversationId: string
}

interface Hooks {
  changed(list: ConversationActivity[]): void
  /** A janela do The Tree está em uso: na frente e com o foco. */
  inUse(): boolean
  /** Mostra um aviso do Windows; `close` o tira de lá. */
  notify(target: ConversationTarget, title: string, body: string): { close(): void } | null
}

type Unseen = Record<
  string,
  { projectId: string; kind: 'new' | 'error' | 'message' | 'created'; from?: string; at?: number }
>

/** Tamanho máximo do texto de um aviso do Windows. */
const MAX_BODY = 100

let hooks: Hooks = { changed: () => undefined, inUse: () => false, notify: () => null }
let unseen: Unseen = {}
/** Não deu para ler o arquivo: nada é gravado por cima dele nesta abertura. */
let readable = false
const live = new Map<
  string,
  { projectId: string; state: 'working' | 'waiting'; wait?: ConversationWait }
>()
/** Retomadas marcadas para quando o limite renovar (limit-resume.ts é quem as guarda). */
const resumes = new Map<string, { projectId: string; at: number }>()
/** Um aviso por conversa: o novo substitui o anterior. */
const shown = new Map<string, { close(): void }>()
/** Conversa que está na tela agora (com a janela em uso ou não). */
let viewing: string | null = null

const file = (): string => join(app.getPath('userData'), 'unseen.json')

let queue: Promise<void> = Promise.resolve()

function save(): void {
  if (!readable) return
  queue = queue
    .then(async () => {
      await writeFile(`${file()}.tmp`, JSON.stringify(unseen), 'utf8')
      await rename(`${file()}.tmp`, file())
    })
    .catch((err) => console.error('Falha ao guardar o que não foi visto:', err))
}

export async function startActivity(next: Hooks): Promise<void> {
  hooks = next
  try {
    const saved = JSON.parse(await readFile(file(), 'utf8')) as Unseen
    // O que chegou enquanto o arquivo era lido vale mais.
    unseen = { ...saved, ...unseen }
    readable = true
  } catch (err) {
    readable = (err as NodeJS.ErrnoException).code === 'ENOENT'
    if (!readable) console.error('Falha ao ler o que não foi visto:', err)
  }
  changed()
}

export function flushActivity(): Promise<void> {
  return queue
}

export function activityList(): ConversationActivity[] {
  const ids = new Set([...live.keys(), ...resumes.keys(), ...Object.keys(unseen)])
  return [...ids].map((conversationId) => ({
    projectId: (live.get(conversationId) ?? resumes.get(conversationId) ?? unseen[conversationId])
      .projectId,
    conversationId,
    live: live.get(conversationId)?.state ?? null,
    wait: live.get(conversationId)?.wait,
    unseen: unseen[conversationId]?.kind ?? null,
    from: unseen[conversationId]?.from,
    unseenAt: unseen[conversationId]?.at,
    resumeAt: resumes.get(conversationId)?.at
  }))
}

function changed(): void {
  hooks.changed(activityList())
}

/** null = nada marcado. */
export function setResumeAt({ projectId, conversationId }: ConversationTarget, at: number | null): void {
  if ((resumes.get(conversationId)?.at ?? null) === at) return
  if (at === null) resumes.delete(conversationId)
  else resumes.set(conversationId, { projectId, at })
  changed()
}

/** `wait`: o cartão que espera, com `state` 'waiting'. */
export function setLive(
  target: ConversationTarget,
  state: 'working' | 'waiting' | null,
  wait?: ConversationWait
): void {
  const { projectId, conversationId } = target
  const now = live.get(conversationId)
  if ((now?.state ?? null) === state && now?.wait?.id === wait?.id) return
  if (state) live.set(conversationId, { projectId, state, wait })
  else live.delete(conversationId)
  changed()
}

/** "{projeto} · {detalhe}", numa linha só e cortado, sem os sinais de Markdown. */
function bodyText(project: string, detail: string): string {
  const clean = detail
    .replace(/[*`#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const text = clean ? `${project} · ${clean}` : project
  return text.length > MAX_BODY ? `${text.slice(0, MAX_BODY - 1).trimEnd()}…` : text
}

/**
 * Algo aconteceu numa conversa: avisa no Windows e marca como não visto, só se ela estiver
 * fora da vista. `mark` null = só o aviso (o sinal já é outro, como "Espera você").
 */
export function tell(
  target: ConversationTarget,
  mark: 'new' | 'error' | null,
  message: { title: string; project: string; detail: string }
): void {
  const { projectId, conversationId } = target
  if (viewing === conversationId && hooks.inUse()) return
  // Agente novo e mensagem de outro agente continuam sendo a novidade até você abrir: a
  // resposta vem junto. Só um erro é mais importante.
  const kind = unseen[conversationId]?.kind
  if (mark && !(mark === 'new' && (kind === 'message' || kind === 'created'))) {
    unseen = { ...unseen, [conversationId]: { projectId, kind: mark, at: Date.now() } }
    save()
    changed()
  }
  shown.get(conversationId)?.close()
  shown.delete(conversationId)
  const note = hooks.notify(target, message.title, bodyText(message.project, message.detail))
  if (note) shown.set(conversationId, note)
}

/** Outro agente mandou mensagem para esta conversa. Sem aviso do Windows: ele vem no fim. */
export function markMessage(target: ConversationTarget, from: string): void {
  const { projectId, conversationId } = target
  if (viewing === conversationId && hooks.inUse()) return
  if (unseen[conversationId]?.kind === 'created') return
  unseen = { ...unseen, [conversationId]: { projectId, kind: 'message', from } }
  save()
  changed()
}

/** Um agente criou esta conversa, e você ainda não a abriu. */
export function markCreated(target: ConversationTarget, from: string): void {
  const { projectId, conversationId } = target
  unseen = { ...unseen, [conversationId]: { projectId, kind: 'created', from } }
  save()
  changed()
}

/** Você viu a conversa: o que era novidade deixa de ser, e o aviso dela sai do Windows. */
function seen(conversationId: string): void {
  shown.get(conversationId)?.close()
  shown.delete(conversationId)
  if (!unseen[conversationId]) return
  const { [conversationId]: _seen, ...rest } = unseen
  unseen = rest
  save()
  changed()
}

/** A tela passou a mostrar esta conversa (null = outra tela). */
export function setViewing(conversationId: string | null): void {
  viewing = conversationId
  if (viewing && hooks.inUse()) seen(viewing)
}

/** Você voltou para a janela: a conversa que estava nela foi vista. */
export function windowFocused(): void {
  if (viewing) seen(viewing)
}

/** Conversa excluída. */
export function forgetActivity(conversationId: string): void {
  if (live.delete(conversationId) || resumes.delete(conversationId)) changed()
  seen(conversationId)
}

/** Projeto removido. */
export function forgetProjectActivity(projectId: string): void {
  for (const a of activityList()) if (a.projectId === projectId) forgetActivity(a.conversationId)
}
