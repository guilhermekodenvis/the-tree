// Sinais de cada conversa para a lista de agentes, os chats rápidos e as abas dos projetos:
// trabalhando, aguardando você, resposta nova e parou com erro.

export interface ConversationActivity {
  projectId: string
  conversationId: string
  /** O que está acontecendo agora; null = parada. */
  live: 'working' | 'waiting' | null
  /** O pedido mais antigo que espera você (só com `live` 'waiting'). */
  wait?: ConversationWait
  /** O que aconteceu e você ainda não viu; some ao abrir a conversa. */
  unseen: 'new' | 'error' | 'message' | 'created' | null
  /** Quem mandou a mensagem ('message') ou criou o agente ('created'). */
  from?: string
  /** Quando `unseen` aconteceu; ausente = de antes da 0.1.8. */
  unseenAt?: number
  /** O limite acabou, e ela continua sozinha nesta hora (S22). */
  resumeAt?: number
}

/** Cartão sem resposta numa conversa: qual é, o tipo e desde quando. */
export interface ConversationWait {
  id: string
  type: 'question' | 'permission'
  at?: number
}

/** Dica de cada sinal, igual em todos os lugares. */
export const ACTIVITY_LABEL = {
  working: 'Trabalhando',
  waiting: 'Aguardando você',
  new: 'Resposta nova',
  error: 'Parou com erro',
  message: 'Mensagem nova',
  created: 'Agente novo'
} as const

export type ActivitySignal = keyof typeof ACTIVITY_LABEL

/** A dica do sinal numa conversa: a mensagem de outro agente diz de quem é. */
export function signalLabel(signal: ActivitySignal, from?: string): string {
  const label = ACTIVITY_LABEL[signal]
  if (signal === 'created' && from) return `${label}, criado por ${from}`
  return signal === 'message' && from ? `${label} de ${from}` : label
}

/** Do mais urgente ao menos: é o que decide o sinal único da aba do projeto. */
const URGENCY: ActivitySignal[] = ['waiting', 'error', 'new', 'message', 'created', 'working']

const COUNT_TEXT: Record<ActivitySignal, (n: number) => string> = {
  waiting: () => 'aguardando você',
  error: (n) => (n === 1 ? 'parou com erro' : 'pararam com erro'),
  new: () => 'com resposta nova',
  message: () => 'com mensagem nova',
  created: (n) => (n === 1 ? 'novo' : 'novos'),
  working: () => 'trabalhando'
}

/** Sinal único da aba e a dica que conta: "1 agente aguardando você, 2 trabalhando". */
export function projectSignal(
  list: ConversationActivity[]
): { signal: ActivitySignal; hint: string } | null {
  const counts = URGENCY.map((signal) => ({
    signal,
    n: list.filter((a) => a.live === signal || a.unseen === signal).length
  })).filter((c) => c.n > 0)
  if (counts.length === 0) return null
  const parts = counts.map(({ signal, n }, i) => {
    const agents = i > 0 ? '' : n === 1 ? ' agente' : ' agentes'
    return `${n}${agents} ${COUNT_TEXT[signal](n)}`
  })
  return { signal: counts[0].signal, hint: parts.join(', ') }
}

// ---- "Esperando você" ----------------------------------------------------------

/** Aprovação de automação que espera o dono. */
export interface PendingApproval {
  projectId: string
  automationId: string
  runId: string
  name: string
  /** Desde quando espera; ausente = não foi guardado. */
  at?: number
}

/**
 * Uma linha da lista "Esperando você". Só o bastante para levar ao lugar: o que foi pedido não
 * vem junto, porque é na conversa, com o cartão inteiro à vista, que se decide.
 */
export interface WaitingRow {
  key: string
  type: 'question' | 'permission' | 'approval' | 'answer'
  projectId: string
  at?: number
  /** Conversa a abrir, no cartão que espera (`item`) ou no fim (null). */
  conversation?: { id: string; item: string | null }
  /** Execução a abrir, com o nome da automação. */
  run?: { automationId: string; runId: string; name: string }
}

export const WAITING_TYPE: Record<Exclude<WaitingRow['type'], 'answer'>, string> = {
  question: 'Fez uma pergunta',
  permission: 'Pede autorização',
  approval: 'Espera aprovação'
}

/** O que espera (a espera mais antiga primeiro) e as respostas novas (a mais recente primeiro). */
export function waitingRows(
  activity: ConversationActivity[],
  approvals: PendingApproval[]
): { waiting: WaitingRow[]; answers: WaitingRow[] } {
  const waiting: WaitingRow[] = approvals.map(({ projectId, automationId, runId, name, at }) => ({
    key: runId,
    type: 'approval',
    projectId,
    at,
    run: { automationId, runId, name }
  }))
  const answers: WaitingRow[] = []
  for (const { projectId, conversationId: id, live, wait, unseen, unseenAt } of activity) {
    if (live === 'waiting' && wait) {
      const item = `${wait.type}-${wait.id}`
      waiting.push({ key: id, type: wait.type, projectId, at: wait.at, conversation: { id, item } })
    } else if (unseen === 'new') {
      answers.push({ key: id, type: 'answer', projectId, at: unseenAt, conversation: { id, item: null } })
    }
  }
  // Sem horário guardado: não se sabe há quanto tempo, então fica no alto.
  waiting.sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
  answers.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
  return { waiting, answers }
}

/** Etiqueta da barra de título; null = nada espera nem é novo. Quem espera vem antes. */
export function waitingLabel(waiting: number, answers: number): string | null {
  if (waiting > 0) return waiting === 1 ? '1 espera você' : `${waiting} esperam você`
  if (answers > 0) return answers === 1 ? '1 resposta nova' : `${answers} respostas novas`
  return null
}

/** "agora", "há 5 min", "há 2 h", "há 3 dias". */
export function since(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return 'agora'
  if (minutes < 60) return `há ${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `há ${hours} h`
  const days = Math.floor(hours / 24)
  return days === 1 ? 'há 1 dia' : `há ${days} dias`
}
