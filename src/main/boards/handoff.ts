// Card entregue a um agente (S23): quando um card entra numa coluna ligada a um agente, ele recebe
// o título e a descrição. Só o dono liga a coluna, na tela.
//
// - O que um agente escreveu chega citado, com o nome dele, mesmo que o dono mova o card. Só o card
//   com o texto inteiro do dono, movido por ele, vale como mensagem dele (e zera a conta da S3).
// - Card criado ou movido por agente passa pelo cartão com o texto inteiro, menos o do CEO (S2). Vale
//   o texto que o dono leu: se mudou enquanto ele decidia, pergunta de novo.
// - Cada entrega conta na S3 do projeto: um card novo não ganha conta nova.
// - Automação (passo, regra ou agente dela) nunca aciona agente por card.
import {
  authorLabel,
  cardParts,
  type BoardCard,
  type BoardColumn,
  type CardDelivery
} from '../../shared/board'
import { MAX_WAITING } from '../../shared/chat'
import { countTurn, askTurns, turnsOver, TURNS } from '../agents/exchange'
import type { AgentManager } from '../agents/manager'
import { clean, oneLine, quoted } from '../agents/text'
import * as projectSettings from '../projects/settings'
import { bypassWarning } from '../tools/project'
import * as store from './store'

/** Quem anota no card: assim a tela, que só não é avisada do que ela mesma fez, atualiza. */
const RULE = { kind: 'automation' as const, name: 'regra da coluna' }
const NOT_DELIVERED = 'Não entregue.'

interface Mover {
  /** Sessão do agente que mexeu no card (ver Caller.owner). */
  owner: string
  signal: AbortSignal
  created: boolean
}

const deliveryOf = (card: BoardCard, moved: string | null): CardDelivery => ({
  moved,
  parts: cardParts(card).map(({ field, by, edited, touched, text }) => ({
    field,
    by: by && 'name' in by ? { ...by, name: clean(oneLine(by.name)) } : by,
    edited,
    ...(touched && { touched }),
    text: clean(text)
  }))
})

const wholeText = (d: CardDelivery): string => d.parts.map((p) => p.text).join('\n\n')

export class CardHandoff {
  constructor(private agents: AgentManager) {}

  private async note(projectId: string, cardId: string, text: string, warn = true): Promise<void> {
    await store.update(projectId, RULE, (b) => {
      const card = b.cards.find((c) => c.id === cardId)
      if (!card) return
      if (warn) card.warning = NOT_DELIVERED
      store.addEvent(card, { at: Date.now(), kind: 'note', text })
    })
  }

  private async delivered(
    projectId: string,
    cardId: string,
    agent: { id: string; name: string }
  ): Promise<void> {
    await store.update(projectId, RULE, (b) => {
      const card = b.cards.find((c) => c.id === cardId)
      if (!card) return
      card.handed = { agentId: agent.id, name: agent.name, at: Date.now() }
      if (card.warning === NOT_DELIVERED) card.warning = null
      store.addEvent(card, { at: Date.now(), kind: 'note', text: `Entregue a ${agent.name}.` })
    })
  }

  private async places(
    projectId: string,
    cardId: string,
    columnId: string
  ): Promise<{ card: BoardCard; column: BoardColumn; agentId: string } | null> {
    const board = await store.get(projectId)
    const card = board.cards.find((c) => c.id === cardId)
    const column = board.columns.find((c) => c.id === columnId)
    const agentId = store.rulesOf(projectId, column)?.agent
    return card && column && agentId && card.columnId === columnId ? { card, column, agentId } : null
  }

  private gone(projectId: string, cardId: string, column: BoardColumn): Promise<void> {
    const text = `O agente da regra de "${column.name}" não existe mais; nada foi entregue.`
    return this.note(projectId, cardId, text)
  }

  /** Uma automação pôs o card aqui: nenhum agente é acionado. */
  async byAutomation(projectId: string, cardId: string, columnId: string): Promise<void> {
    if (!(await this.places(projectId, cardId, columnId))) return
    const text = 'Uma automação pôs o card aqui: ele não foi entregue ao agente da coluna.'
    await this.note(projectId, cardId, text)
  }

  /** O dono criou ou moveu o card. */
  async byOwner(projectId: string, cardId: string, columnId: string): Promise<void> {
    const at = await this.places(projectId, cardId, columnId)
    if (!at) return
    const { card, column, agentId } = at
    const target = (await this.agents.list(projectId)).find((c) => c.id === agentId)
    if (!target) return this.gone(projectId, cardId, column)
    if (this.agents.isWaitingFull(projectId, target.id)) {
      const text = `${target.name} já tem ${MAX_WAITING} mensagens em espera; nada foi entregue.`
      return this.note(projectId, cardId, text)
    }
    const delivery = deliveryOf(card, null)
    const others = delivery.parts.filter((p) => p.by?.kind !== 'user')
    if (others.length > 0 && turnsOver(projectId)) {
      return this.note(
        projectId,
        cardId,
        `Os agentes trocaram ${TURNS} mensagens sem você, e este card tem texto que não é seu. Mande uma mensagem a um deles e mova o card de novo.`
      )
    }
    if (others.length > 0) countTurn(projectId)
    const names = [...new Set(others.map((p) => (p.by && 'name' in p.by ? p.by.name : 'autor não registrado')))]
    const from = others.length > 0 ? { id: '', name: names.join(' e '), card: delivery } : undefined
    try {
      await this.agents.receive(projectId, target.id, from, wholeText(delivery))
    } catch (err) {
      return this.note(projectId, cardId, `O card não chegou a ${target.name}: ${(err as Error).message}`)
    }
    await this.delivered(projectId, cardId, target)
  }

  /**
   * Um agente criou ou moveu o card. Só volta depois de o dono decidir. Devolve o que dizer ao
   * agente; '' = a coluna não entrega a ninguém.
   */
  async byAgent(projectId: string, cardId: string, columnId: string, mover: Mover): Promise<string> {
    let read = ''
    for (;;) {
      // O dono pode ter demorado a responder: confere tudo de novo a cada volta.
      const at = await this.places(projectId, cardId, columnId)
      if (!at) return read ? 'O card saiu da coluna antes de ser entregue.' : ''
      const { card, column, agentId } = at
      const list = await this.agents.list(projectId)
      const self = list.find((c) => c.id === this.agents.conversationOfSession(mover.owner))
      if (!self) {
        await this.byAutomation(projectId, cardId, columnId)
        return 'Automação não entrega card a agente: o card ficou na coluna.'
      }
      const target = list.find((c) => c.id === agentId)
      if (!target) {
        await this.gone(projectId, cardId, column)
        return 'O agente desta coluna não existe mais: o card não foi entregue.'
      }
      if (target.id === self.id) return 'Esta coluna entrega a você mesmo: nada foi enviado.'
      const refuse = async (why: string): Promise<string> => {
        await this.note(projectId, cardId, `Não entregue a ${target.name}: ${why}`)
        return `O card ficou na coluna, mas não foi entregue a ${target.name}: ${why}`
      }
      if (!(await projectSettings.allows(projectId, 'agents-talk'))) {
        return refuse('a conversa entre agentes está bloqueada neste projeto.')
      }
      if (this.agents.isWaitingFull(projectId, target.id)) {
        return refuse(`ele já tem ${MAX_WAITING} mensagens em espera.`)
      }
      const delivery = deliveryOf(card, self.name)
      const now = JSON.stringify([target.id, target.bypass, delivery])
      const over = turnsOver(projectId)
      if (over || !(self.ceo || read === now)) {
        const ask = () => this.ask(mover, self.name, card, column, target, delivery, over)
        const { answer, mine } = over
          ? await askTurns(projectId, mover.signal, ask)
          : { answer: await ask(), mine: true }
        if (answer === 'denied') return refuse('o dono negou. Não tente de novo sem ele pedir.')
        if (answer === 'cancelled' && (mine || mover.signal.aborted)) {
          return refuse('o pedido foi cancelado antes de o dono responder.')
        }
        if (mine) read = now
        continue
      }
      // Daqui até a mensagem ser aceita não há espera (ver agent_send).
      countTurn(projectId)
      const from = { id: self.id, name: self.name, card: delivery }
      try {
        await this.agents.receive(projectId, target.id, from, wholeText(delivery))
      } catch (err) {
        return refuse((err as Error).message)
      }
      await this.delivered(projectId, cardId, target)
      return `O card foi entregue a ${target.name}. A resposta não volta sozinha.`
    }
  }

  private ask(
    mover: Mover,
    name: string,
    card: BoardCard,
    column: BoardColumn,
    target: { name: string; bypass: boolean },
    delivery: CardDelivery,
    over: boolean
  ): Promise<'allowed' | 'allowed-next' | 'denied' | 'cancelled'> {
    const did = mover.created ? 'criou' : 'moveu'
    const where = mover.created ? 'em' : 'para'
    const title = clean(oneLine(card.title))
    const request = `${name} ${did} "${title}" ${where} "${column.name}". Entregar a ${target.name}?`
    const lines = [
      ...(over ? [request, `Permitir libera mais ${TURNS} mensagens entre os agentes.`] : []),
      ...(target.bypass ? [bypassWarning(target.name)] : []),
      ...delivery.parts.flatMap((p) => [
        '',
        `${p.field === 'title' ? 'Título' : 'Descrição'} · ${authorLabel(p)}`,
        quoted(p.text)
      ])
    ]
    return this.agents.askOwner(
      mover.owner,
      over ? `Os agentes trocaram ${TURNS} mensagens sem você` : request,
      lines.join('\n').trim(),
      mover.signal
    )
  }
}
