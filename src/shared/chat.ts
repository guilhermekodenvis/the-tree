// Regras de como os eventos dos agentes viram itens da conversa.
// Usadas pela interface (para mostrar) e pelo processo principal (para salvar o histórico),
// assim os dois lados sempre concordam sobre o que a conversa contém.
import type {
  AgentEvent,
  Attachment,
  ChatDraft,
  ChatItem,
  MessageAuthor,
  PermissionState,
  QuestionAnswers,
  QuestionPartial,
  QuestionState
} from './types'

/** Mensagens em espera por conversa, no máximo (do dono e de outros agentes, somadas). */
export const MAX_WAITING = 5

/** Retomadas depois do limite, no máximo, por mensagem do dono (S22). */
export const RESUMES = 2

const newId = (): string => crypto.randomUUID()

export function addUserMessage(
  items: ChatItem[],
  text: string,
  skills: string[] = [],
  attachments: Attachment[] = []
): ChatItem[] {
  return [
    ...items,
    {
      kind: 'user',
      id: newId(),
      at: Date.now(),
      text,
      ...(skills.length > 0 ? { skills } : {}),
      ...(attachments.length > 0 ? { attachments } : {})
    }
  ]
}

/**
 * Põe a mensagem no fim da conversa, a caminho do agente. Se já estava lá como "Não
 * enviada" ("Tentar de novo"), é a mesma: muda de lugar em vez de duplicar, e continua sendo
 * de quem a escreveu.
 */
export function addUnsent(
  items: ChatItem[],
  id: string,
  message: ChatDraft & { from?: MessageAuthor; byApp?: { n: number } }
): ChatItem[] {
  const before = items.find((item) => item.id === id)
  const from = message.from ?? (before?.kind === 'user' ? before.from : undefined)
  return [
    ...removeUnsent(items, id),
    {
      kind: 'user',
      id,
      at: Date.now(),
      text: message.text,
      ...(from ? { from } : {}),
      ...(message.byApp ? { byApp: message.byApp } : {}),
      ...(message.skills.length > 0 ? { skills: message.skills.map((s) => s.name) } : {}),
      ...(message.attachments.length > 0 ? { attachments: message.attachments } : {}),
      unsent: { state: 'sending', skills: message.skills }
    }
  ]
}

/** Tira da conversa uma mensagem que não chegou ao agente (as enviadas ficam). */
export function removeUnsent(items: ChatItem[], id: string): ChatItem[] {
  return items.filter((item) => !(item.kind === 'user' && item.id === id && item.unsent))
}

/** A mensagem chegou ao agente: vira uma mensagem normal. */
export function setDelivered(items: ChatItem[], id: string): ChatItem[] {
  return items.map((item) => {
    if (item.kind !== 'user' || item.id !== id || !item.unsent) return item
    const { unsent: _unsent, ...sent } = item
    return sent
  })
}

/** O que estava a caminho não chegou ao agente. Sem `id`, vale para todas. */
export function setUndelivered(items: ChatItem[], id?: string): ChatItem[] {
  return items.map((item) =>
    item.kind === 'user' && item.unsent && (id === undefined || item.id === id)
      ? { ...item, unsent: { ...item.unsent, state: 'failed' } }
      : item
  )
}

/** Item que o app pôs ou mudou: se já estava lá, troca no lugar; senão, entra no fim. */
export function putItem(items: ChatItem[], item: ChatItem): ChatItem[] {
  const index = items.findIndex((i) => i.id === item.id && i.kind === item.kind)
  return index === -1 ? [...items, item] : items.with(index, item)
}

export function setPermission(
  items: ChatItem[],
  requestId: string,
  state: PermissionState
): ChatItem[] {
  return items.map((item) =>
    item.kind === 'permission' && item.id === requestId ? { ...item, state } : item
  )
}

/**
 * Marca a pergunta como respondida, fechada ou cancelada. Respostas de perguntas
 * sensíveis (ex.: senha) não ficam guardadas: viram "•••".
 */
export function setQuestion(
  items: ChatItem[],
  requestId: string,
  state: QuestionState,
  answers: QuestionAnswers | null,
  partial?: QuestionPartial
): ChatItem[] {
  return items.map((item) => {
    if (item.kind !== 'question' || item.id !== requestId || item.state !== 'pending') return item
    if (!answers) return { ...item, state, ...(partial ? { partial } : {}) }
    const safe: QuestionAnswers = {}
    for (const q of item.questions) {
      const given = answers[q.id]
      if (given) safe[q.id] = q.secret ? ['•••'] : given
    }
    return { ...item, state, answers: safe }
  })
}

/** Aplica um evento à lista de itens. Eventos que não aparecem na tela devolvem a mesma lista. */
export function applyEvent(items: ChatItem[], event: AgentEvent): ChatItem[] {
  switch (event.type) {
    case 'text': {
      // Pedaços do mesmo bloco de texto se juntam no mesmo balão, mesmo que uma nota do
      // app tenha entrado no meio (ver putItem).
      const index = items.findLastIndex((i) => i.kind === 'assistant' && i.id === event.key)
      const bubble = items[index]
      if (bubble?.kind === 'assistant') {
        return items.with(index, { ...bubble, text: bubble.text + event.text })
      }
      return [...items, { kind: 'assistant', id: event.key, at: Date.now(), text: event.text }]
    }
    case 'tool': {
      // O mesmo id de novo atualiza a linha (ex.: comando que terminou).
      const index = items.findIndex((item) => item.kind === 'tool' && item.id === event.id)
      const tool: ChatItem = { kind: 'tool', id: event.id, name: event.name, detail: event.detail }
      if (index === -1) return [...items, tool]
      return items.map((item, i) => (i === index ? tool : item))
    }
    case 'permission':
      return [
        ...items,
        {
          kind: 'permission',
          id: event.requestId,
          at: Date.now(),
          title: event.title,
          detail: event.detail,
          state: 'pending',
          ...(event.ownerOnly ? { ownerOnly: true as const } : {}),
          ...(event.more?.length ? { more: event.more } : {}),
          ...(event.offersNext ? { offersNext: true as const } : {})
        }
      ]
    case 'permission-cancelled':
      // Vale para pedidos de autorização e para perguntas com o mesmo id.
      return setQuestion(
        setPermission(items, event.requestId, 'cancelled'),
        event.requestId,
        'cancelled',
        null,
        event.partial
      )
    case 'question':
      return [
        ...items,
        {
          kind: 'question',
          id: event.requestId,
          at: Date.now(),
          questions: event.questions,
          state: 'pending'
        }
      ]
    case 'question-resolved':
      return setQuestion(items, event.requestId, event.state, event.answers)
    case 'permission-resolved':
      return setPermission(items, event.requestId, event.state)
    case 'note':
      return [...items, { kind: 'note', id: newId(), at: Date.now(), text: event.message }]
    case 'error':
      return [...items, { kind: 'error', id: newId(), at: Date.now(), text: event.message }]
    case 'status':
    case 'resume-id':
    case 'compacted':
      return items
  }
}

/**
 * Ao carregar uma conversa salva, pedidos que ficaram sem resposta já não valem:
 * o processo que os fez não existe mais. Mensagem que estava a caminho quando o app fechou
 * fica "Não enviada". `partials` traz o que estava preenchido em cada
 * pergunta (por id), que passa a aparecer no cartão cancelado.
 */
export function settleSaved(
  items: ChatItem[],
  partials: Record<string, QuestionPartial> = {}
): ChatItem[] {
  return setUndelivered(items).map((item) => {
    if (item.kind === 'permission' && item.state === 'pending') {
      return { ...item, state: 'cancelled' }
    }
    if (item.kind === 'question' && item.state === 'pending') {
      const partial = partials[item.id]
      return { ...item, state: 'cancelled', ...(partial ? { partial } : {}) }
    }
    return item
  })
}
