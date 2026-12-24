// Novidades do projeto para o CEO: o que se passou nas outras conversas desde a última
// mensagem do dono a ele. A tela mostra a lista; o texto que o CEO recebe é montado em
// main/agents/news.ts.

/** Uma linha da lista: "{agente} · {hora} · {o que houve}". */
export interface NewsEntry {
  /** Id da conversa. Um agente pode ter mais de uma linha (respondeu e foi mudado). */
  agent: string
  name: string
  at: number
  /** Começo da última resposta, ou "criado por ...", "mudado por ..." e "apagado por ...". */
  text: string
}

export interface ProjectNews {
  /** O dono bloqueou a conversa entre agentes: nada vai junto. */
  blocked: boolean
  entries: NewsEntry[]
}

/** "14:05" hoje; "23/12 às 14:05" em outro dia. */
export function newsTime(ms: number): string {
  const d = new Date(ms)
  const time = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  if (d.toDateString() === new Date().toDateString()) return time
  return `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${time}`
}

export const newsAgents = (entries: NewsEntry[]): number =>
  new Set(entries.map((entry) => entry.agent)).size
