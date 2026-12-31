// Motor das automações: agenda, enfileira e roda os fluxos.
//
// - Cada automação tem a sua fila: se um disparo chega com outra execução ainda
//   rodando (ou esperando aprovação), ele espera a vez.
// - Os passos rodam em ordem; "se" escolhe um caminho, loops repetem o corpo.
//   Qualquer erro para tudo e avisa.
// - A aprovação humana pausa a execução e grava onde parou. Ela continua mesmo
//   que o app seja fechado e aberto de novo, e expira em 2 dias.
// - O agendador confere os horários a cada 30 s e ao voltar da suspensão. Horário
//   perdido (app fechado, PC desligado) roda ao voltar, se a automação pedir.
import { powerMonitor } from 'electron'
import { randomUUID } from 'node:crypto'
import { isAbsolute, join } from 'node:path'
import type { PendingApproval } from '../../shared/activity'
import { agentInfo, resolveSettings } from '../../shared/agents'
import {
  APPROVAL_TTL,
  ATTENTION,
  EMAIL_LIMIT,
  expressionsIn,
  codeOf,
  flowProblems,
  givenNames,
  givenTexts,
  locate,
  mentions,
  nextOccurrence,
  RUN_STATUS_LABELS,
  walk,
  type AgentStep,
  type Automation,
  type AutomationRun,
  type AutomationSites,
  type AutomationSummary,
  type WebSite,
  type Frame,
  type Guidance,
  type NodeRecord,
  type RunSummary,
  type Step,
  type Trigger
} from '../../shared/automation'
import type { ChatItem } from '../../shared/types'
import * as boards from '../boards/store'
import * as connectors from '../connectors/store'
import * as projects from '../projects/store'
import { withSkills } from '../skills/prompt'
import * as skills from '../skills/store'
import { quoted } from '../agents/text'
import { runAgentOnce } from './agent-run'
import { authorOf, cited, cleanText, senderOf } from './guidance'
import type { RunSites } from '../tools/web-access'
import { keepReady, openCell, type Cell } from './isolation'
import { coerce, render, show } from './js'
import { changesBetween, sealOf, skillPrint } from './seal'
import { powerKey } from '../../shared/integrity'
import { decided, isOff } from '../integrity/seal'
import * as store from './store'

/** Atraso a partir do qual um disparo conta como "perdido". */
const LATE_MS = 2 * 60 * 1000
const TICK_MS = 30 * 1000

export interface EngineHooks {
  /** Algo mudou nas automações ou execuções deste projeto. */
  changed(projectId: string): void
  /** Aviso do Windows; clicar leva para a execução. */
  notify(title: string, body: string, target: { projectId: string; automationId: string; runId: string }): void
  /**
   * Uma execução foi gravada (estado novo, vista, terminou). As regras do quadro usam
   * para mostrar o estado no card e mover o card quando a execução termina.
   */
  runChanged?(run: AutomationRun): void
  /** Chamada de fora (S15): ainda pode começar? Sem resposta, não começa. */
  outsideMayStart?(run: AutomationRun): Promise<boolean>
  /** Passo "Mover card": leva o card da execução para a coluna (contando como entrada). */
  moveCard?(projectId: string, cardId: string, columnId: string, automationName: string): Promise<void>
}

/** Pausa para aprovação: guarda onde parou. */
class Pause {
  constructor(readonly position: Frame[]) {}
}

/** Rejeitado, e o ramo "Rejeitado" já rodou: a execução termina ali. */
class Rejected {}

interface Ctx {
  run: AutomationRun
  cwd: string
  vars: Record<string, unknown>
  emails: number
  signal: AbortSignal
  /** Onde o código desta execução roda (S20); aberto no primeiro trecho de código. */
  cell: Promise<Cell> | null
  /** Posição atual (uma moldura por nível de aninhamento). */
  position: Frame[]
  /** Voltas dos loops em andamento. */
  iteration: number[]
}

const sameIteration = (a: number[], b: number[]): boolean =>
  a.length === b.length && a.every((n, i) => n === b[i])

function summary(run: AutomationRun): RunSummary {
  const { id, automationId, trigger, status, createdAt, startedAt, endedAt, seen, error } = run
  return { id, automationId, trigger, status, createdAt, startedAt, endedAt, seen, error }
}

/** Mudou por fora do app (S21): só o dono religa, na janela de conferir. */
const held = (automationId: string): boolean => isOff(powerKey.one('automation', automationId))
const runHeld = (run: AutomationRun): boolean => isOff(powerKey.run(run.automationId, run.id))
const refuseHeld = ({ id, name }: Automation): void => {
  if (held(id)) throw new Error(`A automação "${name}" está desligada até o dono conferir.`)
}

export class AutomationEngine {
  /** Execuções rodando agora, com o controle para cancelar. */
  private live = new Map<string, AbortController>()
  /** Automações com a fila sendo processada (evita começar duas de uma vez). */
  private busy = new Set<string>()
  private timer: NodeJS.Timeout | null = null
  private lastBroadcast = new Map<string, number>()

  constructor(private hooks: EngineHooks) {}

  // ---- Início e fim -----------------------------------------------------------

  async init(): Promise<void> {
    // Execuções que estavam rodando quando o app fechou não têm como continuar.
    for (const automation of await store.loadAutomations()) {
      for (const run of (await store.loadRuns(automation.id)).values()) {
        if (run.status === 'running') {
          this.finishNodes(run, 'O app foi fechado durante a execução.')
          Object.assign(run, {
            status: 'failed',
            endedAt: Date.now(),
            seen: false,
            error: 'O app foi fechado durante a execução.'
          })
          await store.saveRun(run)
        }
        // O quadro confere cada execução de card: aplica a regra de fim que ficou
        // para trás (ex.: a que falhou acima, com o app fechado).
        if (run.trigger === 'card') this.hooks.runChanged?.(run)
      }
      void this.processQueue(automation.id)
    }
    this.timer = setInterval(() => void this.tick(), TICK_MS)
    powerMonitor.on('resume', () => void this.tick())
    powerMonitor.on('unlock-screen', () => void this.tick())
    await this.tick()
  }

  /** Ao sair do app: interrompe o que está rodando. */
  async stopAll(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    for (const controller of this.live.values()) controller.abort('shutdown')
    // Dá um instante para as execuções gravarem o estado.
    const deadline = Date.now() + 3000
    while (this.live.size > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50))
  }

  // ---- Automações -------------------------------------------------------------

  /** `outside` = com as chamadas de fora. As ferramentas dos agentes pedem sem: eles não as veem. */
  async list(projectId: string, outside = true): Promise<AutomationSummary[]> {
    const all = (await store.loadAutomations()).filter((a) => a.projectId === projectId)
    return Promise.all(all.map((a) => this.summarize(a, outside)))
  }

  private async summarize(automation: Automation, outside = true): Promise<AutomationSummary> {
    const runs = [...(await store.loadRuns(automation.id)).values()].filter(
      (r) => outside || r.trigger !== 'webhook'
    )
    const active = runs
      .filter((r) => r.status === 'running' || r.status === 'waiting' || r.status === 'queued')
      .sort((a, b) => b.createdAt - a.createdAt)[0]
    return {
      automation,
      sitesSuspended: (await this.sitesOf(automation)).suspended,
      nextRunAt: this.nextRun(automation),
      active: active ? { runId: active.id, status: active.status } : null,
      unseen: runs.filter((r) => !r.seen && ATTENTION.includes(r.status)).length
    }
  }

  private nextRun(automation: Automation): number | null {
    if (!automation.enabled) return null
    const from = Math.max(automation.armedAt, automation.lastFireAt ?? 0)
    return nextOccurrence(automation.trigger, from)?.getTime() ?? null
  }

  /** Execuções que pedem atenção e ainda não foram vistas, no projeto. */
  async unseen(projectId: string): Promise<number> {
    return (await this.list(projectId)).reduce((sum, s) => sum + s.unseen, 0)
  }

  /** Aprovações que esperam o dono, em todos os projetos. */
  async waiting(): Promise<PendingApproval[]> {
    const list: PendingApproval[] = []
    for (const { id, projectId } of await store.loadAutomations()) {
      for (const run of (await store.loadRuns(id)).values()) {
        if (run.status !== 'waiting') continue
        const at = run.nodes.findLast((n) => n.status === 'waiting')?.startedAt
        list.push({ projectId, automationId: id, runId: run.id, name: run.automationName, at })
      }
    }
    return list
  }

  async create(projectId: string, name?: string): Promise<Automation> {
    if (!(await projects.get(projectId))) throw new Error('Este projeto não existe mais.')
    const all = await store.loadAutomations()
    const used = new Set(all.filter((a) => a.projectId === projectId).map((a) => a.name))
    let clean = name?.trim().slice(0, 80)
    if (!clean) {
      let n = 1
      clean = 'Nova automação'
      while (used.has(clean)) clean = `Nova automação ${++n}`
    }
    const now = Date.now()
    const automation: Automation = {
      id: randomUUID(),
      projectId,
      name: clean,
      enabled: true,
      trigger: { kind: 'manual' },
      whenMissed: 'run',
      steps: [],
      createdAt: now,
      updatedAt: now,
      armedAt: now,
      lastFireAt: null
    }
    await store.saveAutomations([...all, automation])
    this.hooks.changed(projectId)
    return automation
  }

  // ---- Sites com as contas do dono (regra S18) ----------------------------------
  //
  // Só a tela chama os três métodos abaixo: `save`, que as ferramentas dos agentes também usam,
  // não mexe na lista. O sim do dono vale para o conteúdo que ele viu (seal.ts): mudou um passo,
  // um prompt, um código ou o texto de uma skill, por quem for, os sites ficam suspensos.

  private async sitesOf(automation: Automation): Promise<AutomationSites> {
    const sites = automation.webSites ?? []
    if (sites.length === 0) return { sites, print: '', suspended: false, changes: [] }
    const now = await sealOf(automation.projectId, automation.steps)
    const seal = automation.webSeal
    return {
      sites,
      print: now.print,
      suspended: seal?.print !== now.print,
      changes: changesBetween(seal ?? { print: '', steps: [], skills: [], connectors: [] }, now)
    }
  }

  private async changeSites(
    id: string,
    change: (current: Automation) => Promise<Partial<Automation>>
  ): Promise<AutomationSites> {
    const found = (await store.loadAutomations()).find((a) => a.id === id)
    if (!found) throw new Error('Esta automação não existe mais.')
    refuseHeld(found)
    decided(powerKey.one('sites', id))
    const made = await change(found)
    // Entre ler e gravar, um agente pode ter mudado os passos: grava por cima da de agora.
    const all = await store.loadAutomations()
    const next = all.map((a) => (a.id === id ? { ...a, ...made, updatedBy: 'você' } : a))
    await store.saveAutomations(next)
    this.hooks.changed(found.projectId)
    return this.webSites(id)
  }

  async webSites(id: string): Promise<AutomationSites> {
    const found = (await store.loadAutomations()).find((a) => a.id === id)
    if (!found) throw new Error('Esta automação não existe mais.')
    return this.sitesOf(found)
  }

  /** Marcar o primeiro site vale para o conteúdo de agora; nos seguintes, nada é confirmado. */
  setWebSites(id: string, sites: WebSite[]): Promise<AutomationSites> {
    return this.changeSites(id, async (a) => ({
      webSites: sites,
      webSeal:
        sites.length === 0
          ? undefined
          : (a.webSites ?? []).length === 0
            ? await sealOf(a.projectId, a.steps)
            : a.webSeal
    }))
  }

  confirmWebSites(id: string, print: unknown): Promise<AutomationSites> {
    return this.changeSites(id, async (a) => {
      const seal = await sealOf(a.projectId, a.steps)
      if (seal.print !== print) {
        throw new Error('A automação mudou de novo enquanto você lia. Veja outra vez.')
      }
      return { webSeal: seal }
    })
  }

  /**
   * Sites em que um passo desta execução pode usar as contas, agora. O que vale é o que está
   * rodando: os passos copiados para a execução e o texto das skills que o agente recebeu, e
   * não só a automação como está gravada.
   */
  private async sitesFor(run: AutomationRun, used: Map<string, string>): Promise<RunSites> {
    const automation = (await store.loadAutomations()).find((a) => a.id === run.automationId)
    if (!automation || !automation.webSites?.length) return { sites: [] }
    if (isOff(powerKey.one('sites', automation.id)) || held(automation.id)) {
      return { sites: [], off: 'changed' }
    }
    const seal = automation.webSeal
    const [now, running] = [
      await sealOf(automation.projectId, automation.steps),
      await sealOf(automation.projectId, run.steps)
    ]
    const same =
      seal !== undefined &&
      seal.print === now.print &&
      seal.print === running.print &&
      [...used].every(([id, print]) => seal.skills.some((s) => s.id === id && s.print === print))
    if (!same) return { sites: [], off: 'changed' }
    // Orientação ou card que o dono não escreveu: um agente mandaria nas contas por eles.
    if (run.foreignCard || (run.guidance?.from.kind === 'agent' && !run.guidance.allowed)) {
      return { sites: [], off: 'foreign' }
    }
    return { sites: automation.webSites }
  }

  /**
   * Grava as mudanças feitas na tela (nome, gatilho, passos...), menos os sites com as contas.
   * `by`: quem mudou, como o dono vai ler.
   */
  async save(input: Automation, by = 'você'): Promise<AutomationSummary> {
    const all = await store.loadAutomations()
    const current = all.find((a) => a.id === input.id)
    if (!current) throw new Error('Esta automação não existe mais.')
    refuseHeld(current)
    const name = String(input.name ?? '').trim().slice(0, 80)
    if (!name) throw new Error('O nome não pode ficar vazio.')
    const trigger = cleanTrigger(input.trigger)
    const enabled = input.enabled !== false
    // Mudou o horário ou religou: o horário passa a valer a partir de agora
    // (não dispara na hora por um horário que já tinha passado).
    const rearm = enabled !== current.enabled || JSON.stringify(trigger) !== JSON.stringify(current.trigger)
    const next: Automation = {
      ...current,
      name,
      enabled,
      trigger,
      whenMissed: input.whenMissed === 'skip' ? 'skip' : 'run',
      steps: Array.isArray(input.steps) ? input.steps : current.steps,
      updatedAt: Date.now(),
      updatedBy: by,
      armedAt: rearm ? Date.now() : current.armedAt,
      lastFireAt: rearm ? null : current.lastFireAt
    }
    await store.saveAutomations(all.map((a) => (a.id === next.id ? next : a)))
    this.hooks.changed(next.projectId)
    return this.summarize(next)
  }

  async remove(id: string): Promise<void> {
    const all = await store.loadAutomations()
    const automation = all.find((a) => a.id === id)
    if (!automation) return
    for (const run of (await store.loadRuns(id)).values()) {
      this.live.get(run.id)?.abort('cancel')
      // Na fila ou esperando aprovação: vira cancelada antes de sumir, para o card que
      // a disparou não ficar para sempre "Na fila".
      if (run.status === 'queued' || run.status === 'waiting') {
        Object.assign(run, { status: 'cancelled', endedAt: Date.now(), approval: null, resume: null })
        await this.persist(run)
      }
    }
    await store.saveAutomations(all.filter((a) => a.id !== id))
    await store.removeRuns(id)
    this.hooks.changed(automation.projectId)
  }

  /** Ao remover um projeto: some com as automações dele. */
  async removeProject(projectId: string): Promise<void> {
    for (const a of (await store.loadAutomations()).filter((x) => x.projectId === projectId)) {
      await this.remove(a.id)
    }
  }

  // ---- Execuções --------------------------------------------------------------

  async runs(automationId: string): Promise<RunSummary[]> {
    return [...(await store.loadRuns(automationId)).values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(summary)
  }

  async getRun(automationId: string, runId: string): Promise<AutomationRun> {
    const run = (await store.loadRuns(automationId)).get(runId)
    if (!run) throw new Error('Esta execução não existe mais.')
    return run
  }

  async markSeen(automationId: string, runId: string): Promise<void> {
    const run = await this.getRun(automationId, runId)
    if (run.seen) return
    run.seen = true
    await this.persist(run)
  }

  /** "Rodar agora", com ou sem orientação. Devolve o id da execução (que pode ficar na fila). */
  async runNow(automationId: string, guidance?: { text: unknown; from: Guidance['from']; allowed?: boolean }): Promise<string> {
    const text = cleanText(guidance?.text, 'A orientação')
    return this.enqueue(
      automationId,
      'manual',
      undefined,
      guidance && text
        ? { text, from: guidance.from, ...(guidance.allowed ? { allowed: true as const } : {}) }
        : undefined
    )
  }

  /**
   * Regra de uma coluna do quadro: roda a automação para o card que entrou. O id da
   * execução vem de quem chama, que já o guardou no card antes (assim nenhum aviso de
   * mudança chega antes de o card saber qual é a execução dele).
   */
  async runForCard(automationId: string, cardId: string, runId: string): Promise<void> {
    await this.enqueue(automationId, 'card', { cardId, runId })
  }

  /**
   * Chamada de fora (S15), já conferida em webhook/service.ts, que chama uma por vez. Uma roda e no
   * máximo uma espera: null = não coube. `print`: o conteúdo que o dono autorizou.
   */
  async runFromOutside(automationId: string, text: string, print: string): Promise<string | null> {
    const active = [...(await store.loadRuns(automationId)).values()].filter((r) =>
      ['queued', 'waiting', 'running'].includes(r.status)
    )
    const mine = active.filter((r) => r.trigger === 'webhook').length
    const taken = active.some((r) => r.trigger !== 'webhook')
    if (mine >= (taken ? 1 : 2)) return null
    return this.enqueue(
      automationId,
      'webhook',
      undefined,
      text ? { text, from: { kind: 'outside' } } : undefined,
      print
    )
  }

  /** A automação existe e é deste projeto? (Regras apontam para automações por id.) */
  async exists(automationId: string, projectId: string): Promise<boolean> {
    return (await store.loadAutomations()).some(
      (a) => a.id === automationId && a.projectId === projectId
    )
  }

  async cancel(automationId: string, runId: string): Promise<void> {
    const run = await this.getRun(automationId, runId)
    const controller = this.live.get(runId)
    if (controller) {
      controller.abort('cancel')
      return
    }
    if (run.status === 'queued' || run.status === 'waiting') {
      this.finishNodes(run, 'Execução cancelada.')
      Object.assign(run, { status: 'cancelled', endedAt: Date.now(), approval: null, resume: null })
      await this.persist(run)
      void this.processQueue(automationId)
    }
  }

  /**
   * "Parar todos" do projeto: cancela o que roda, espera aprovação ou está na fila. Só a tela
   * chama. As da fila saem primeiro, senão uma começaria no lugar da que parou.
   */
  async stopProject(projectId: string): Promise<void> {
    const mine = (await store.loadAutomations()).filter((a) => a.projectId === projectId)
    const runs = (await Promise.all(mine.map(async (a) => [...(await store.loadRuns(a.id)).values()]))).flat()
    const active = runs.filter((r) => ['queued', 'waiting', 'running'].includes(r.status))
    const still = active.filter((r) => !this.live.has(r.id))
    for (const run of active) run.stopped = true
    for (const run of still) {
      this.finishNodes(run, 'Você parou.')
      Object.assign(run, { status: 'cancelled', endedAt: Date.now(), approval: null, resume: null })
    }
    for (const run of active) this.live.get(run.id)?.abort('cancel')
    for (const run of still) await this.persist(run)
  }

  /**
   * Resposta à aprovação humana. Aprovou: continua. Rejeitou: roda o ramo "Rejeitado" e
   * termina; sem passos nele, encerra na hora. Só a tela chama.
   */
  async decide(automationId: string, runId: string, approve: boolean, why?: unknown): Promise<void> {
    const reason = cleanText(why, 'O motivo')
    const run = await this.getRun(automationId, runId)
    if (run.status !== 'waiting' || !run.approval || !run.resume) {
      throw new Error('Esta execução não está mais esperando aprovação.')
    }
    if (runHeld(run)) {
      throw new Error('Os passos desta execução mudaram por fora do The Tree. Confira antes de responder.')
    }
    const record = [...run.nodes].reverse().find((n) => n.stepId === run.approval?.stepId && n.status === 'waiting')
    const step = locate(run.steps, run.approval.stepId)?.step
    const branch = step?.kind === 'approval' ? (step.rejected ?? []) : []
    const said = `${approve ? 'Você aprovou.' : 'Você rejeitou.'}${reason ? ` Motivo: ${reason}` : ''}`
    if (record) record.decision = { approved: approve, reason }
    if (givenTexts(run.steps).includes('motivo')) run.vars.motivo = reason
    run.seen = true
    if (!approve && branch.length === 0) {
      if (record) Object.assign(record, { status: 'failed', endedAt: Date.now(), error: said })
      // Loops em volta da aprovação também param aqui.
      this.finishNodes(run, 'Você rejeitou.')
      Object.assign(run, { status: 'rejected', endedAt: Date.now(), approval: null, resume: null })
      await this.persist(run)
      void this.processQueue(automationId)
      return
    }
    if (record) Object.assign(record, { status: 'succeeded', endedAt: Date.now(), output: said })
    const resume = run.resume
    if (!approve) resume.position[resume.position.length - 1].branch = 'rejected'
    run.approval = null
    void this.execute(run, resume.position, resume.emails)
  }

  private async enqueue(
    automationId: string,
    trigger: AutomationRun['trigger'],
    card?: { cardId: string; runId: string },
    guidance?: Guidance,
    outside?: string
  ): Promise<string> {
    const automation = (await store.loadAutomations()).find((a) => a.id === automationId)
    if (!automation) throw new Error('Esta automação não existe mais.')
    refuseHeld(automation)
    const run: AutomationRun = {
      id: card?.runId ?? randomUUID(),
      automationId,
      projectId: automation.projectId,
      automationName: automation.name,
      trigger,
      cardId: card?.cardId ?? null,
      ...(guidance ? { guidance } : {}),
      ...(outside !== undefined ? { outside } : {}),
      status: 'queued',
      createdAt: Date.now(),
      startedAt: null,
      endedAt: null,
      seen: trigger === 'manual',
      error: null,
      steps: structuredClone(automation.steps),
      nodes: [],
      result: null,
      vars: {},
      approval: null,
      resume: null
    }
    await this.persist(run)
    void this.processQueue(automationId)
    return run.id
  }

  /** O dono conferiu uma execução que estava na fila. */
  checked(automationId: string): void {
    void this.processQueue(automationId)
  }

  /** Começa a próxima da fila, se nenhuma estiver rodando ou esperando. */
  private async processQueue(automationId: string): Promise<void> {
    if (this.busy.has(automationId)) return
    this.busy.add(automationId)
    try {
      const runs = [...(await store.loadRuns(automationId)).values()]
      if (runs.some((r) => r.status === 'running' || r.status === 'waiting')) return
      const next = runs.filter((r) => r.status === 'queued' && !runHeld(r)).sort((a, b) => a.createdAt - b.createdAt)[0]
      if (next) void this.execute(next, null, 0)
    } finally {
      this.busy.delete(automationId)
    }
  }

  /** Roda (ou continua, com `resume`) uma execução até o fim ou até uma pausa. */
  private async execute(run: AutomationRun, resume: Frame[] | null, emails: number): Promise<void> {
    const controller = new AbortController()
    this.live.set(run.id, controller)
    // Antes de qualquer await: a fila já vê esta execução como "rodando".
    run.status = 'running'
    run.startedAt ??= Date.now()
    run.resume = null
    const project = await projects.get(run.projectId)
    if (!resume) {
      run.vars = {
        agora: new Date().toLocaleString('pt-BR'),
        execucao: { id: run.id, gatilho: run.trigger, automacao: run.automationName },
        // Como o card está agora (título e coluna podem ter mudado desde que entrou).
        card: null
      }
      if (run.cardId) {
        const { value, byOwner } = await cardVar(run.projectId, run.cardId)
        run.vars.card = value
        if (!byOwner) run.foreignCard = true
      }
    }
    // Existem sempre, vazias sem texto: um passo pode falar delas sem dar erro.
    for (const name of givenTexts(run.steps)) {
      run.vars[name] ??= name === 'orientacao' ? (run.guidance?.text ?? '') : ''
    }
    await this.persist(run)

    const ctx: Ctx = {
      run,
      cwd: project?.path ?? '',
      vars: run.vars,
      emails,
      signal: controller.signal,
      cell: null,
      position: [],
      iteration: []
    }
    // A página isolada abre enquanto o resto começa: com o computador cheio, ela demora.
    let hasCode = false
    walk(run.steps, (step) => {
      hasCode ||= codeOf(step).length > 0
    })
    if (hasCode) keepReady(true)
    // Cancelar no meio de um código não espera ele terminar.
    controller.signal.addEventListener('abort', () => this.closeCell(ctx))

    try {
      if (!project) throw new Error('O projeto desta automação não existe mais.')
      if (run.trigger === 'webhook') await this.refuseChanged(run, true)
      if (!resume) {
        const problems = flowProblems(run.steps)
        if (run.steps.length === 0) throw new Error('A automação não tem passos.')
        if (problems.length > 0) {
          throw new Error(`Passo "${problems[0].step.name}": ${problems[0].problems[0]}`)
        }
      }
      await this.runSteps(ctx, run.steps, resume)
      run.status = 'succeeded'
    } catch (err) {
      if (err instanceof Pause && !controller.signal.aborted) {
        run.status = 'waiting'
        run.resume = { position: err.position, emails: ctx.emails }
        run.seen = false
      } else if (err instanceof Rejected && !controller.signal.aborted) {
        // Loops em volta da aprovação também param aqui.
        this.finishNodes(run, 'Você rejeitou.')
        run.status = 'rejected'
      } else if (controller.signal.aborted) {
        const shutdown = controller.signal.reason === 'shutdown'
        const message = shutdown ? 'O app foi fechado durante a execução.' : 'Execução cancelada.'
        this.finishNodes(run, message)
        run.status = shutdown ? 'failed' : 'cancelled'
        run.error = shutdown ? message : null
        run.seen = !shutdown
      } else {
        const message = err instanceof Error ? err.message : String(err)
        this.finishNodes(run, message)
        run.status = 'failed'
        run.error = message
        run.seen = false
      }
    } finally {
      this.live.delete(run.id)
      this.closeCell(ctx)
      if (hasCode) keepReady(false)
    }

    run.vars = ctx.vars
    if (run.status !== 'waiting') run.endedAt = Date.now()
    await this.persist(run)
    this.announce(run)
    void this.processQueue(run.automationId)
  }

  /**
   * Chamada de fora: o sim do dono vale para um conteúdo exato. Ao começar e ao seguir
   * depois de uma aprovação (`gate`), a chamada tem de continuar ligada e a automação de agora ser a
   * autorizada; no meio (os passos já são uma cópia), o que pode mudar é a skill e a conta de e-mail.
   */
  private async refuseChanged(
    run: AutomationRun,
    gate: boolean,
    used = new Map<string, string>()
  ): Promise<void> {
    const allowed = gate ? ((await this.hooks.outsideMayStart?.(run)) ?? false) : true
    const now = await sealOf(run.projectId, run.steps)
    const read = [...used].every(([id, print]) => now.skills.some((s) => s.id === id && s.print === print))
    if (!allowed || !read || now.print !== run.outside) {
      throw new Error('A chamada de fora parou aqui: o que ela faz mudou, ou ela foi desligada.')
    }
  }

  /** Avisos do Windows ao terminar mal ou ao pedir aprovação. */
  private announce(run: AutomationRun): void {
    const target = { projectId: run.projectId, automationId: run.automationId, runId: run.id }
    if (run.status === 'failed') {
      this.hooks.notify(`Automação falhou: ${run.automationName}`, run.error ?? 'Veja o histórico.', target)
    } else if (run.status === 'waiting' && run.approval) {
      this.hooks.notify(`Aprovação pendente: ${run.automationName}`, run.approval.message.slice(0, 200), target)
    } else if (run.status === 'succeeded' && run.trigger !== 'manual') {
      this.hooks.notify(`Automação concluída: ${run.automationName}`, RUN_STATUS_LABELS.succeeded, target)
    }
  }

  /** Passos que ficaram "rodando" quando a execução parou viram falha. */
  private finishNodes(run: AutomationRun, message: string): void {
    for (const node of run.nodes) {
      if (node.status === 'running' || node.status === 'waiting') {
        Object.assign(node, { status: 'failed', endedAt: Date.now(), error: node.error ?? message })
      }
    }
  }

  private async persist(run: AutomationRun): Promise<void> {
    await store.saveRun(run)
    this.hooks.changed(run.projectId)
    this.hooks.runChanged?.(run)
  }

  /** Avisa a tela no máximo uma vez por segundo (conversa do agente ao vivo). */
  private progress(run: AutomationRun): void {
    const last = this.lastBroadcast.get(run.id) ?? 0
    if (Date.now() - last < 1000) return
    this.lastBroadcast.set(run.id, Date.now())
    this.hooks.changed(run.projectId)
  }

  // ---- Passos -----------------------------------------------------------------

  /** Roda um trecho de código isolado. Se o isolamento não abrir, o passo falha. */
  private async evaluate(ctx: Ctx, code: string): Promise<unknown> {
    if (ctx.signal.aborted) throw new Error('Execução cancelada.')
    ctx.cell ??= openCell()
    return (await ctx.cell).evaluate(code, ctx.vars)
  }

  private render(ctx: Ctx, template: string): Promise<string> {
    return render(template, (code) => this.evaluate(ctx, code))
  }

  /**
   * Como `render`, mas o que vem da orientação, do motivo ou de variáveis feitas com eles entra
   * citado. A citação é do app: quem escreveu o passo não tem como pedir o texto solto.
   */
  private renderCited(
    ctx: Ctx,
    template: string,
    cite: (text: string, about: 'orientacao' | 'motivo' | null) => string
  ): Promise<string> {
    const given = givenNames(ctx.run.steps)
    const own = givenTexts(ctx.run.steps)
    return render(template, async (code) => {
      const value = await this.evaluate(ctx, code)
      if (!given.some((name) => mentions(code, name))) return value
      const text = show(value).trim()
      return text && cite(text, own.find((name) => mentions(code, name)) ?? null)
    })
  }

  private closeCell(ctx: Ctx): void {
    ctx.cell?.then((cell) => cell.close()).catch(() => undefined)
    ctx.cell = null
  }

  private async runSteps(ctx: Ctx, steps: Step[], resume: Frame[] | null): Promise<void> {
    const start = resume ? resume[0].index : 0
    for (let i = start; i < steps.length; i++) {
      const here = resume && i === start ? resume : null
      ctx.position.push({ index: i })
      try {
        await this.runStep(ctx, steps[i], here)
      } finally {
        ctx.position.pop()
      }
    }
  }

  private record(ctx: Ctx, step: Step, input: string | null): NodeRecord {
    const node: NodeRecord = {
      stepId: step.id,
      iteration: [...ctx.iteration],
      status: 'running',
      startedAt: Date.now(),
      endedAt: null,
      input,
      output: null,
      error: null
    }
    ctx.run.nodes.push(node)
    return node
  }

  private existing(ctx: Ctx, step: Step): NodeRecord | undefined {
    return [...ctx.run.nodes]
      .reverse()
      .find((n) => n.stepId === step.id && sameIteration(n.iteration, ctx.iteration))
  }

  private async done(ctx: Ctx, node: NodeRecord, output: unknown): Promise<void> {
    Object.assign(node, { status: 'succeeded', endedAt: Date.now(), output })
    await this.persist(ctx.run)
  }

  private async runStep(ctx: Ctx, step: Step, resume: Frame[] | null): Promise<void> {
    if (ctx.signal.aborted) throw new Error('Execução cancelada.')
    const frame = ctx.position[ctx.position.length - 1]

    // Continuando depois da aprovação: o passo já foi resolvido. Rejeitado, roda o ramo dele
    // (ou continua nele, se a pausa foi lá dentro) e a execução termina.
    if (step.kind === 'approval' && resume) {
      if (resume[0].branch !== 'rejected') return
      frame.branch = 'rejected'
      await this.runSteps(ctx, step.rejected ?? [], resume.length > 1 ? resume.slice(1) : null)
      throw new Rejected()
    }

    let node = resume ? this.existing(ctx, step) : undefined
    try {
      switch (step.kind) {
        case 'approval': {
          const message = await this.renderCited(ctx, step.message, (text, about) =>
            about === 'motivo'
              ? `\nMotivo da aprovação anterior:\n${quoted(text)}\n`
              : `\nOrientação recebida de ${ctx.run.guidance ? senderOf(ctx.run.guidance) : 'você'}:\n${quoted(text)}\n`
          )
          node = this.record(ctx, step, message)
          node.status = 'waiting'
          ctx.run.approval = { stepId: step.id, message, expiresAt: Date.now() + APPROVAL_TTL }
          throw new Pause(ctx.position.map((f) => ({ ...f })))
        }

        case 'if': {
          let branch = resume?.[0].branch === 'rejected' ? undefined : resume?.[0].branch
          if (!branch) {
            const value = await this.evaluate(ctx, step.condition)
            branch = value ? 'then' : 'else'
            node = this.record(ctx, step, step.condition)
            node.branch = branch
            await this.done(ctx, node, Boolean(value))
          }
          frame.branch = branch
          await this.runSteps(ctx, step[branch], resume && resume.length > 1 ? resume.slice(1) : null)
          return
        }

        case 'loop': {
          const source = step.mode === 'each' ? step.list : step.count
          const value = await this.evaluate(ctx, source)
          let total: number
          let items: unknown[] = []
          if (step.mode === 'each') {
            if (!Array.isArray(value)) throw new Error(`"${source}" não é uma lista: ${show(value).slice(0, 120)}`)
            items = value
            total = items.length
          } else {
            total = Number(value)
            if (!Number.isInteger(total) || total < 0) throw new Error(`"${source}" não é um número inteiro de vezes.`)
            if (total > 10_000) throw new Error('Um loop pode repetir no máximo 10.000 vezes.')
          }
          if (!node) node = this.record(ctx, step, source)
          node.status = 'running'
          node.output = `${total} ${total === 1 ? 'volta' : 'voltas'}`
          await this.persist(ctx.run)
          const first = resume?.[0].iteration ?? 0
          for (let it = first; it < total; it++) {
            if (step.mode === 'each') ctx.vars[step.item] = items[it]
            ctx.vars[step.index] = it
            frame.iteration = it
            ctx.iteration.push(it)
            try {
              const inner = resume && it === first && resume.length > 1 ? resume.slice(1) : null
              await this.runSteps(ctx, step.body, inner)
            } finally {
              ctx.iteration.pop()
            }
          }
          await this.done(ctx, node, node.output)
          return
        }

        case 'set': {
          node = this.record(ctx, step, step.code)
          const value = coerce(await this.evaluate(ctx, step.code), step.type, `A variável "${step.variable}"`)
          ctx.vars[step.variable] = value
          await this.done(ctx, node, value)
          return
        }

        case 'agent':
          await this.runAgent(ctx, step)
          return

        case 'email': {
          // Página nova: um trecho de antes não pode ter mexido no endereço nem no texto que saem.
          this.closeCell(ctx)
          const to = (await this.render(ctx, step.to))
            .split(/[,;\n]/)
            .map((s) => s.trim())
            .filter(Boolean)
          const subject = await this.render(ctx, step.subject)
          const text = await this.render(ctx, step.body)
          node = this.record(ctx, step, `Para: ${to.join(', ')}\nAssunto: ${subject}\n\n${text}`)
          if (to.length === 0) throw new Error('Nenhum destinatário.')
          const invalid = to.find((addr) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr))
          if (invalid) throw new Error(`Endereço inválido: ${invalid}`)
          this.refuseGivenAddress(ctx, step.to, to)
          if (ctx.run.trigger === 'webhook') await this.refuseChanged(ctx.run, false)
          if (ctx.emails + to.length > EMAIL_LIMIT) {
            throw new Error(`Limite de ${EMAIL_LIMIT} e-mails por execução atingido (já enviados: ${ctx.emails}).`)
          }
          await connectors.send(step.connectorId ?? '', { to, subject, text })
          ctx.emails += to.length
          await this.done(ctx, node, `Enviado para ${to.join(', ')}`)
          return
        }

        case 'result': {
          node = this.record(ctx, step, step.value)
          let value: unknown
          if (step.type === 'list') {
            value = await this.evaluate(ctx, step.value)
            if (!Array.isArray(value)) throw new Error(`O resultado deveria ser uma lista: ${show(value).slice(0, 120)}`)
          } else {
            value = (await this.render(ctx, step.value)).trim()
            if (step.type === 'file' && !isAbsolute(String(value))) value = join(ctx.cwd, String(value))
          }
          ctx.run.result = { type: step.type, value }
          await this.done(ctx, node, value)
          return
        }

        case 'moveCard': {
          node = this.record(ctx, step, null)
          const cardId = ctx.run.cardId
          if (ctx.run.trigger !== 'card' || !cardId) {
            throw new Error('Esta execução não veio de um card do quadro.')
          }
          if (!step.columnId) throw new Error('Escolha a coluna para onde o card vai.')
          if (!this.hooks.moveCard) throw new Error('O quadro não está disponível.')
          await this.hooks.moveCard(ctx.run.projectId, cardId, step.columnId, ctx.run.automationName)
          await this.done(ctx, node, 'Card movido')
          return
        }
      }
    } catch (err) {
      if (err instanceof Pause || err instanceof Rejected) throw err
      if (node && node.status !== 'failed') {
        Object.assign(node, {
          status: 'failed',
          endedAt: Date.now(),
          error: err instanceof Error ? err.message : String(err)
        })
      }
      throw err
    }
  }

  /**
   * Regra S16: a orientação e o motivo nunca dizem para quem o e-mail vai. `flowProblems` já barra
   * o uso direto; aqui para o endereço que chegou por outro caminho, como a resposta de um agente.
   */
  private refuseGivenAddress(ctx: Ctx, written: string, to: string[]): void {
    // Endereços inteiros: "dono@empresa.com" não é "dono@empresa.com.br".
    const literal = new Set(written.toLowerCase().match(/[^\s@,;'"`<>(){}]+@[^\s@,;'"`<>(){}]+/g))
    // Com texto de fora (S15) nem a resposta de um agente vale: ele leu aquele texto.
    const unwritten =
      ctx.run.trigger === 'webhook' && to.find((address) => !literal.has(address.toLowerCase()))
    if (unwritten) {
      throw new Error(
        `Em chamadas de fora, o e-mail só vai para endereços escritos no passo. ${unwritten} não está lá.`
      )
    }
    const texts = givenTexts(ctx.run.steps).map((name) =>
      name === 'orientacao' ? (ctx.run.guidance?.text ?? '') : ctx.run.nodes.map((n) => n.decision?.reason ?? '').join('\n')
    )
    const has = (text: string, address: string): boolean => text.toLowerCase().includes(address.toLowerCase())
    const refused = to.find((address) => !literal.has(address.toLowerCase()) && texts.some((text) => has(text, address)))
    if (refused) {
      throw new Error(
        `O endereço ${refused} está na orientação ou no motivo, que não podem dizer para quem o e-mail vai. Escreva o endereço no passo.`
      )
    }
  }

  private async runAgent(ctx: Ctx, step: AgentStep): Promise<void> {
    const { guidance } = ctx.run
    const title = `Orientação para esta execução, ${authorOf(guidance)}`
    const asked = await this.renderCited(ctx, step.prompt, (text, about) => {
      const what =
        about === 'motivo'
          ? 'Motivo que o dono escreveu ao aprovar ou rejeitar'
          : about === 'orientacao'
            ? title
            : 'Texto feito a partir da orientação ou do motivo desta execução'
      return `\n\n${cited(what, text)}\n\n`
    })
    // O passo que já põe a orientação no pedido não a recebe duas vezes.
    const placed =
      givenTexts(ctx.run.steps).includes('orientacao') &&
      expressionsIn(step.prompt).some((code) => mentions(code, 'orientacao'))
    const display = guidance && !placed ? `${asked}\n\n${cited(title, guidance.text)}` : asked
    const node = this.record(ctx, step, display)
    // O agente pode levar uma hora: não segura uma página aberta. Abre outra se precisar.
    this.closeCell(ctx)
    await this.persist(ctx.run)

    const chosen = await skills.contents(ctx.run.projectId, step.skills)
    const used = new Map(step.skills.map((id, i) => [id, skillPrint(chosen[i])]))
    // Depois de ler as skills: o texto conferido é o que vai para o agente.
    const outside = ctx.run.trigger === 'webhook'
    if (outside) await this.refuseChanged(ctx.run, false, used)
    const format = FORMAT_HINT[step.output.variable ? step.output.type : 'text']
    const prompt = withSkills(display + format, chosen)
    const name = agentInfo(step.agent)?.name ?? step.agent

    try {
      const { text, items } = await runAgentOnce({
        agent: step.agent,
        projectId: ctx.run.projectId,
        actor: `automação ${ctx.run.automationName}`,
        webSites: () => this.sitesFor(ctx.run, used),
        cwd: ctx.cwd,
        limited: outside,
        settings: resolveSettings(step.agent, { model: step.model, effort: step.effort }),
        prompt,
        display,
        signal: ctx.signal,
        onProgress: (transcript) => {
          node.transcript = transcript
          this.progress(ctx.run)
        }
      })
      node.transcript = items
      let value: unknown = text
      if (step.output.variable) {
        value = parseOutput(text, step.output.type, `A resposta do ${name}`)
        ctx.vars[step.output.variable] = value
      }
      await this.done(ctx, node, value)
    } catch (err) {
      const items = (err as { items?: ChatItem[] }).items
      if (items) node.transcript = items
      throw err
    }
  }

  // ---- Agendador --------------------------------------------------------------

  private async tick(): Promise<void> {
    const now = Date.now()
    const all = await store.loadAutomations()
    let changed = false
    for (const automation of all) {
      // Aprovações que passaram do prazo.
      for (const run of (await store.loadRuns(automation.id)).values()) {
        if (run.status === 'waiting' && run.approval && run.approval.expiresAt <= now) {
          this.finishNodes(run, 'A aprovação expirou (2 dias sem resposta).')
          Object.assign(run, {
            status: 'expired',
            endedAt: now,
            seen: false,
            approval: null,
            resume: null,
            error: 'A aprovação expirou (2 dias sem resposta).'
          })
          await this.persist(run)
          this.hooks.notify(`Aprovação expirou: ${run.automationName}`, 'A execução foi encerrada.', {
            projectId: run.projectId,
            automationId: run.automationId,
            runId: run.id
          })
          void this.processQueue(automation.id)
        }
      }

      if (!automation.enabled || held(automation.id)) continue
      const due = this.nextRun(automation)
      if (due === null || due > now) continue
      automation.lastFireAt = now
      changed = true
      const late = now - due > LATE_MS
      if (!late) void this.enqueue(automation.id, 'schedule')
      else if (automation.whenMissed === 'run') void this.enqueue(automation.id, 'missed')
    }
    if (changed) await store.saveAutomations([...all])
  }
}

const FORMAT_HINT: Record<string, string> = {
  text: '',
  number:
    '\n\nFormato da resposta: termine com um bloco ```json contendo só um número. Esse bloco será lido por um programa.',
  boolean:
    '\n\nFormato da resposta: termine com um bloco ```json contendo só true ou false. Esse bloco será lido por um programa.',
  list: '\n\nFormato da resposta: termine com um bloco ```json contendo só uma lista (array JSON). Esse bloco será lido por um programa.',
  object:
    '\n\nFormato da resposta: termine com um bloco ```json contendo só um objeto JSON. Esse bloco será lido por um programa.'
}

/**
 * A variável `card` das execuções disparadas por um card; null se o card sumiu. `byOwner`: título e
 * descrição, como estão, são do dono (card antigo, sem autor guardado, não se sabe: não conta).
 */
async function cardVar(
  projectId: string,
  cardId: string
): Promise<{ value: Record<string, unknown> | null; byOwner: boolean }> {
  const board = await boards.get(projectId).catch(() => null)
  const card = board?.cards.find((c) => c.id === cardId)
  if (!board || !card) return { value: null, byOwner: true }
  const value = {
    id: card.id,
    titulo: card.title,
    descricao: card.description,
    coluna: board.columns.find((c) => c.id === card.columnId)?.name ?? ''
  }
  const { title, description } = card.authors ?? {}
  return { value, byOwner: title?.kind === 'user' && description?.kind === 'user' }
}

/** Lê a resposta do agente no tipo pedido (o último bloco ```json, se houver). */
function parseOutput(text: string, type: string, what: string): unknown {
  if (type === 'text') return text.trim()
  const blocks = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)]
  const candidate = blocks.length > 0 ? blocks[blocks.length - 1][1] : text
  let value: unknown
  try {
    value = JSON.parse(candidate.trim())
  } catch {
    if (type === 'number' || type === 'boolean') value = candidate.trim()
    else throw new Error(`${what} não trouxe um JSON válido no formato pedido.`)
  }
  return coerce(value, type, what)
}

/** Gatilho só com campos válidos. */
function cleanTrigger(trigger: Trigger): Trigger {
  const time = /^\d{1,2}:\d{2}$/.test((trigger as { time?: string }).time ?? '')
    ? (trigger as { time: string }).time
    : '09:00'
  switch (trigger?.kind) {
    case 'once':
      return { kind: 'once', date: /^\d{4}-\d{2}-\d{2}$/.test(trigger.date) ? trigger.date : '', time }
    case 'daily':
      return { kind: 'daily', time }
    case 'weekly':
      return {
        kind: 'weekly',
        days: [...new Set((trigger.days ?? []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))],
        time
      }
    case 'monthly':
      return { kind: 'monthly', day: Math.min(31, Math.max(1, Math.round(Number(trigger.day) || 1))), time }
    default:
      return { kind: 'manual' }
  }
}
