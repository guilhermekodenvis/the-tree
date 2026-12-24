// Quantas mensagens os agentes de um projeto trocaram sem o dono falar (S3). Sem um limite,
// dois agentes conversando entre si gastariam o limite de uso dele sem ninguém ver.
//
// Conta por projeto, só na memória do processo principal: nenhuma ferramenta lê nem muda.
// Quem zera é a mensagem do próprio dono, em qualquer conversa do projeto (manager.ts,
// dispatch). Reabrir o app também começa do zero: o que ficou em espera só volta a andar
// quando o dono manda.

/** Mensagens seguidas até o app perguntar, e quantas cada "Permitir" libera. */
export const TURNS = 10

const talks = new Map<string, { count: number; limit: number }>()

const talkOf = (projectId: string): { count: number; limit: number } =>
  talks.get(projectId) ?? { count: 0, limit: TURNS }

/** A próxima mensagem precisa do dono. */
export function turnsOver(projectId: string): boolean {
  const { count, limit } = talkOf(projectId)
  return count >= limit
}

/** Conta uma mensagem aceita (entregue ou em espera). */
export function countTurn(projectId: string): void {
  const talk = talkOf(projectId)
  talks.set(projectId, { ...talk, count: talk.count + 1 })
}

/** O dono permitiu: mais 10, já contando a que perguntou. */
export function extendTurns(projectId: string): void {
  const { count } = talkOf(projectId)
  talks.set(projectId, { count, limit: count + TURNS })
}

/** O dono falou com um agente do projeto (ou o projeto saiu do app). */
export function resetTurns(projectId: string): void {
  talks.delete(projectId)
}
