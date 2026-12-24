// Sinais de cada conversa para a lista de agentes, os chats rápidos e as abas dos projetos:
// trabalhando, aguardando você, resposta nova e parou com erro.

export interface ConversationActivity {
  projectId: string
  conversationId: string
  /** O que está acontecendo agora; null = parada. */
  live: 'working' | 'waiting' | null
  /** O que aconteceu e você ainda não viu; some ao abrir a conversa. */
  unseen: 'new' | 'error' | 'message' | 'created' | null
  /** Quem mandou a mensagem ('message') ou criou o agente ('created'). */
  from?: string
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
