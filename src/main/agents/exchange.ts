// Quantas mensagens os agentes de um projeto trocaram sem o dono falar (S3). Sem um limite,
// dois agentes conversando entre si gastariam o limite de uso dele sem ninguém ver.
//
// Conta por projeto, só na memória do processo principal: nenhuma ferramenta lê nem muda.
// Quem zera é a mensagem do próprio dono, em qualquer conversa do projeto (manager.ts,
// dispatch). Reabrir o app também começa do zero: o que ficou em espera só volta a andar
// quando o dono manda.

import type { OwnerAnswer } from './manager'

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
function extendTurns(projectId: string): void {
  const { count } = talkOf(projectId)
  talks.set(projectId, { count, limit: count + TURNS })
}

/** A pergunta do limite que está aberta em cada projeto. */
const asking = new Map<string, Promise<OwnerAnswer>>()

/**
 * Pergunta do limite: um cartão só por projeto. Quem chega com ele aberto espera a mesma
 * resposta: "Permitir" libera todos, até o novo limite; "Negar" nega todos. `mine`: o cartão
 * era deste pedido. 'cancelled' de um cartão alheio não é resposta: tente de novo.
 */
export async function askTurns(
  projectId: string,
  signal: AbortSignal,
  ask: () => Promise<OwnerAnswer>
): Promise<{ answer: OwnerAnswer; mine: boolean }> {
  const open = asking.get(projectId)
  if (open) return { answer: await orAborted(open, signal), mine: false }
  const mine = ask()
    .then((answer) => {
      if (answer === 'allowed' && turnsOver(projectId)) extendTurns(projectId)
      return answer
    })
    .finally(() => asking.delete(projectId))
  asking.set(projectId, mine)
  // Se abrir o cartão falhar, quem espera tenta com o próprio.
  return { answer: await mine, mine: true }
}

/** A resposta do cartão de outro, ou 'cancelled' se quem espera desistir antes. */
function orAborted(open: Promise<OwnerAnswer>, signal: AbortSignal): Promise<OwnerAnswer> {
  if (signal.aborted) return Promise.resolve('cancelled')
  return new Promise((resolve) => {
    const onAbort = (): void => resolve('cancelled')
    signal.addEventListener('abort', onAbort, { once: true })
    open
      .catch((): OwnerAnswer => 'cancelled')
      .then((answer) => {
        signal.removeEventListener('abort', onAbort)
        resolve(answer)
      })
  })
}

/** O dono falou com um agente do projeto (ou o projeto saiu do app). */
export function resetTurns(projectId: string): void {
  talks.delete(projectId)
}
