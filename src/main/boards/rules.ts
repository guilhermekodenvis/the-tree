// Regras das colunas do quadro, ligadas às automações.
//
// - Quando um card ENTRA numa coluna com regra (criado nela ou movido para ela, por
//   você, por uma automação ou por um agente), roda a automação escolhida para ele.
//   Mover dentro da mesma coluna não conta.
// - Quando a execução termina, o card vai para a coluna de "terminou bem" ou de
//   "falhou" da coluna onde a regra disparou, se ele ainda estiver lá.
// - O vínculo card ↔ execução fica no arquivo do quadro (CardRun), então tudo isso
//   continua valendo depois de o app fechar (ex.: uma aprovação que espera dias).
//
// Toda mudança de card que pode disparar regra passa por aqui (a tela, os agentes e o
// passo "Mover card"); o store só guarda.
import { randomUUID } from 'node:crypto'
import type { AutomationRun, RunStatus } from '../../shared/automation'
import type { BoardCard, CardActor } from '../../shared/board'
import type { AutomationEngine } from '../automations/engine'
import type { CardHandoff } from './handoff'
import * as store from './store'

const ACTIVE: RunStatus[] = ['queued', 'running', 'waiting']
const isActive = (status: RunStatus): boolean => ACTIVE.includes(status)

export interface RuleHooks {
  /** Aviso do Windows sobre um card; clicar abre o card no quadro. */
  notify(title: string, body: string, target: { projectId: string; cardId: string }): void
}

export class BoardRules {
  constructor(
    private engine: AutomationEngine,
    private hooks: RuleHooks,
    private handoff: CardHandoff
  ) {}

  // ---- Operações com regra ---------------------------------------------------------

  async addCard(
    projectId: string,
    input: { columnId?: unknown; title: unknown; description?: unknown },
    by: CardActor
  ): Promise<{ board: store.MoveResult['board']; card: BoardCard }> {
    const result = await store.addCard(projectId, input, by)
    await this.entered(projectId, result.card.id, result.card.columnId, by)
    return { board: await store.get(projectId), card: result.card }
  }

  /** Card que um agente pôs numa coluna ligada a outro (S23). '' = a coluna não entrega. */
  handOver(...args: Parameters<CardHandoff['byAgent']>): Promise<string> {
    return this.handoff.byAgent(...args)
  }

  /** Move o card e aplica as regras de saída e de entrada. */
  async moveCard(
    projectId: string,
    cardId: unknown,
    columnId: unknown,
    toIndex: unknown,
    by: CardActor
  ): Promise<store.MoveResult> {
    const result = await store.moveCard(projectId, cardId, columnId, toIndex, by)
    if (result.limited) {
      this.hooks.notify(
        'Card parado no quadro',
        `"${result.card.title}": ficou indo e voltando entre colunas. Mova o card você mesmo para continuar.`,
        { projectId, cardId: result.card.id }
      )
    }
    if (result.moved && result.fromColumnId !== result.card.columnId) {
      await this.left(projectId, result.card, result.fromColumnId)
      await this.entered(projectId, result.card.id, result.card.columnId, by)
      return { ...result, board: await store.get(projectId) }
    }
    return result
  }

  async removeCard(projectId: string, cardId: unknown): Promise<store.MoveResult['board']> {
    const card = (await store.get(projectId)).cards.find((c) => c.id === cardId)
    const board = await store.removeCard(projectId, cardId)
    // Execução na fila de um card que não existe mais: não tem por que rodar.
    if (card?.run && card.run.status === 'queued') {
      await this.engine.cancel(card.run.automationId, card.run.runId).catch(() => undefined)
    }
    return board
  }

  // ---- Entrar e sair -------------------------------------------------------------------

  /** O card entrou na coluna: roda a automação da regra dela, se houver. */
  private async entered(
    projectId: string,
    cardId: string,
    columnId: string,
    by: CardActor
  ): Promise<void> {
    const board = await store.get(projectId)
    const column = board.columns.find((c) => c.id === columnId)
    const columnRules = store.rulesOf(projectId, column)
    if (columnRules?.agent) {
      // Movido por agente: a ferramenta dele pede o dono e entrega (tools/board.ts). O movimento do
      // dono não espera o agente iniciar.
      if (by.kind === 'user') {
        this.handoff
          .byOwner(projectId, cardId, columnId)
          .catch((err) => console.error('Falha ao entregar o card:', err))
      } else if (by.kind === 'automation') {
        await this.handoff.byAutomation(projectId, cardId, columnId)
      }
      return
    }
    const automationId = columnRules?.onEnter
    if (!column || !automationId) return

    if (!(await this.engine.exists(automationId, projectId))) {
      await store.update(projectId, { kind: 'user' }, (b) => {
        const card = b.cards.find((c) => c.id === cardId)
        if (card) {
          store.addEvent(card, {
            at: Date.now(),
            kind: 'note',
            text: `A regra de "${column.name}" aponta para uma automação removida; nada rodou.`
          })
        }
      })
      return
    }

    // O card guarda a execução antes de ela existir: os avisos dela já o encontram.
    const runId = randomUUID()
    await store.update(projectId, { kind: 'automation', name: 'regra da coluna' }, (b) => {
      const card = b.cards.find((c) => c.id === cardId)
      if (card) {
        card.run = { automationId, runId, columnId, status: 'queued', seen: true, handled: false }
      }
    })
    try {
      await this.engine.runForCard(automationId, cardId, runId)
    } catch (err) {
      await store.update(projectId, { kind: 'user' }, (b) => {
        const card = b.cards.find((c) => c.id === cardId)
        if (!card) return
        card.run = null
        store.addEvent(card, {
          at: Date.now(),
          kind: 'note',
          text: `A automação da regra de "${column.name}" não pôde rodar: ${(err as Error).message}`
        })
      })
    }
  }

  /** O card saiu da coluna: execução dele ainda na fila é cancelada. */
  private async left(projectId: string, card: BoardCard, fromColumnId: string): Promise<void> {
    const run = card.run
    if (!run || run.columnId !== fromColumnId || run.status !== 'queued') return
    await this.engine.cancel(run.automationId, run.runId).catch(() => undefined)
  }

  // ---- Fim da execução -----------------------------------------------------------------

  /**
   * Uma execução foi gravada. Se veio de um card: atualiza o estado mostrado no card
   * e, ao terminar, move o card conforme a regra (uma vez só: `handled`).
   */
  async runChanged(run: AutomationRun): Promise<void> {
    if (run.trigger !== 'card' || !run.cardId) return
    const board = await store.get(run.projectId).catch(() => null)
    const card = board?.cards.find((c) => c.id === run.cardId)
    if (!board || !card) return
    const terminal = !isActive(run.status)

    // A execução não é mais a do card (ele entrou noutra coluna com regra depois).
    if (card.run?.runId !== run.id) {
      const told = card.history.some((e) => e.kind === 'run' && e.runId === run.id)
      if (!terminal || told) return
      await store.update(run.projectId, { kind: 'automation', name: run.automationName }, (b) => {
        const c = b.cards.find((x) => x.id === run.cardId)
        if (!c) return
        this.runEvent(c, run)
        store.addEvent(c, {
          at: Date.now(),
          kind: 'note',
          text: `A automação ${run.automationName} terminou depois de o card mudar de coluna; ele ficou onde está.`
        })
      })
      return
    }

    const link = card.run
    const same = link.status === run.status && link.seen === run.seen
    if (same && (!terminal || link.handled)) return

    let moveTo: string | null = null
    await store.update(run.projectId, { kind: 'automation', name: run.automationName }, (b) => {
      const c = b.cards.find((x) => x.id === run.cardId)
      if (!c?.run || c.run.runId !== run.id) return
      const statusChanged = c.run.status !== run.status
      c.run.status = run.status
      c.run.seen = run.seen
      // Aguardando você: entra no histórico, com o link para aprovar.
      if (statusChanged && (run.status === 'waiting' || terminal)) this.runEvent(c, run)
      if (!terminal || c.run.handled) return
      c.run.handled = true

      // "Parar todos": levar o card para outra coluna poderia rodar a automação dela.
      if (run.stopped) {
        store.addEvent(c, { at: Date.now(), kind: 'note', text: 'Você parou todos; o card ficou onde está.' })
        return
      }

      const origin = b.columns.find((col) => col.id === c.run?.columnId)
      const rules = store.rulesOf(run.projectId, origin)
      const target = run.status === 'succeeded' ? rules?.onSuccess : rules?.onFailure
      if (!target) return
      const originName = origin?.name ?? 'a coluna da regra'
      if (c.columnId !== c.run.columnId) {
        store.addEvent(c, {
          at: Date.now(),
          kind: 'note',
          text: `A automação ${run.automationName} terminou, mas o card já tinha saído de "${originName}"; ele ficou onde está.`
        })
        return
      }
      if (!b.columns.some((col) => col.id === target)) {
        store.addEvent(c, {
          at: Date.now(),
          kind: 'note',
          text: `A coluna para onde o card iria foi excluída; ele ficou em "${originName}".`
        })
        return
      }
      moveTo = target
    })

    if (moveTo) {
      await this.moveCard(run.projectId, run.cardId, moveTo, null, {
        kind: 'automation',
        name: run.automationName
      }).catch((err) => console.error('Falha ao mover o card pela regra:', err))
    }
  }

  private runEvent(card: BoardCard, run: AutomationRun): void {
    store.addEvent(card, {
      at: Date.now(),
      kind: 'run',
      automationId: run.automationId,
      runId: run.id,
      automation: run.automationName,
      status: run.status
    })
  }
}
