// Chamadas de fora (S15): quem liga, o que vale, os limites e quando o túnel fica aberto.
//
// - Só a tela liga, troca a chave e confirma. Nenhuma ferramenta de agente chega aqui.
// - O sim do dono vale para o conteúdo que ele leu. Mudou qualquer parte, por quem for, pausa.
// - Quem chama só recebe "recebido" ou 404; o motivo de uma recusa fica na tela do dono.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { flowProblems, STEP_LABELS, walk, type Automation, type AutomationRun, type WebSite } from '../../shared/automation'
import { powerKey } from '../../shared/integrity'
import {
  DAY_LIMIT, HOUR_LIMIT, TEXT_LIMIT,
  type TunnelState, type WebhookContent, type WebhookKey, type WebhookPause, type WebhookState
} from '../../shared/webhook'
import { clean } from '../agents/text'
import type { AutomationEngine } from '../automations/engine'
import { changesBetween, contentParts, digest, sealOf } from '../automations/seal'
import { loadAutomations } from '../automations/store'
import { decided, isOff } from '../integrity/seal'
import * as projects from '../projects/store'
import { openReceiver, type Desk, type Receiver } from './receiver'
import { load, save, type Hook, type OutsideSeal } from './store'
import { closeLeftover, closeTunnel, findTunnelProgram, onTunnelStatus, openTunnel, tunnelIdOf, tunnelStatus } from './tunnel'

const HOUR_MS = 60 * 60 * 1000
/** Uma skill muda no disco sem avisar ninguém: o app confere de tempos em tempos. */
const REVIEW_MS = 60_000

export interface WebhookHooks {
  engine: AutomationEngine
  changed(): void
  /** Aviso do Windows; clicar mostra o app. */
  notify(title: string, body: string): void
  /** A porta do receptor é do app: os agentes não a alcançam pelo navegador deles. */
  onPort(port: number): void
}

const token = (bytes: number): string => randomBytes(bytes).toString('base64url')
const hashOf = (key: string): string => createHash('sha256').update(key).digest('hex')
const today = (): string => new Date().toLocaleDateString('sv')
const keyOf = (id: string): string => powerKey.one('webhook', id)

/** Compara em tempo constante. Sem automação, compara com um valor qualquer, para demorar igual. */
function sameKey(key: string, hash: string | undefined): boolean {
  const [a, b] = [Buffer.from(hashOf(key), 'hex'), Buffer.from(hash ?? hashOf(''), 'hex')]
  return a.length === b.length && timingSafeEqual(a, b) && hash !== undefined
}

export async function outsideSeal(a: Automation): Promise<OutsideSeal> {
  const content = await sealOf(a.projectId, a.steps)
  const sites = structuredClone(a.webSites ?? [])
  return { print: digest([a.name, content.print, sites]), content, sites }
}

const siteText = (sites: WebSite[]): string =>
  sites.map((s) => `${s.host}: ${s.level === 'act' ? 'ler e mexer' : 'só ler'}`).join('\n') || 'Nenhum'

/** O que nunca funcionaria numa chamada de fora: melhor dizer antes de ligar. */
function problemsOf(a: Automation): string[] {
  const found = flowProblems(a.steps).map(({ step, problems }) => `Passo "${step.name}": ${problems[0]}`)
  if (a.steps.length === 0) found.push('A automação não tem passos.')
  walk(a.steps, (step) => {
    if (step.kind === 'agent' && step.agent !== 'claude') {
      found.push(
        `Passo "${step.name}": o ChatGPT lê arquivos do computador inteiro, e isso não dá para limitar. Troque para o Claude.`
      )
    }
    if (step.kind === 'moveCard') {
      found.push(`Passo "${step.name}": "${STEP_LABELS.moveCard}" só funciona quando um card dispara a automação.`)
    }
  })
  return found
}

export class Webhooks {
  private receiver: Receiver | null = null
  private timer: NodeJS.Timeout | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private saving: NodeJS.Timeout | null = null
  private closed = false

  constructor(private hooks: WebhookHooks) {
    onTunnelStatus(() => hooks.changed())
  }

  /** Uma coisa por vez: duas chamadas juntas não passam as duas pelo mesmo lugar vazio. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.queue.then(work)
    this.queue = mine.catch(() => undefined)
    return mine
  }

  async start(): Promise<void> {
    this.closed = false
    await closeLeftover().catch(() => undefined)
    await this.review()
    await this.sync()
    this.timer = setInterval(() => {
      void this.review()
        // O programa do túnel pode ter sido instalado depois.
        .then(() => (this.receiver && tunnelStatus() === 'closed' ? this.sync() : undefined))
        .catch(() => undefined)
    }, REVIEW_MS)
  }

  /** Ao sair do app: nada fica aberto. */
  async stop(): Promise<void> {
    this.closed = true
    if (this.timer) clearInterval(this.timer)
    if (this.saving) {
      clearTimeout(this.saving)
      await save().catch(() => undefined)
    }
    await this.inTurn(() => this.shut())
  }

  private async shut(): Promise<void> {
    await closeTunnel()
    const old = this.receiver
    this.receiver = null
    await old?.close()
  }

  /** Aberto só enquanto alguma automação recebe chamadas e há um endereço. */
  sync(): Promise<void> {
    return this.inTurn(async () => {
      const { tunnel, hooks } = await load()
      const needed =
        !this.closed && tunnel.address !== '' && !isOff(keyOf('tunnel')) &&
        hooks.some((h) => h.on && !isOff(keyOf(h.automationId)))
      if (!needed) await this.shut()
      else {
        if (!this.receiver) {
          this.receiver = await openReceiver(this.desk)
          this.hooks.onPort(this.receiver.port)
        }
        await openTunnel(tunnel, this.receiver.port)
      }
      this.hooks.changed()
    })
  }

  /** Porta do receptor; só os testes usam. */
  get port(): number | null {
    return this.receiver?.port ?? null
  }

  // ---- O que chega --------------------------------------------------------------------------

  private address = ''
  private desk: Desk = {
    host: () => this.address || null,
    check: async (id, key) => {
      const { tunnel, hooks } = await load()
      const hook = hooks.find((h) => h.on && h.id === id)
      if (!sameKey(key, hook?.hash) || !hook || isOff(keyOf(hook.automationId)) || isOff(keyOf('tunnel')) || !tunnel.address) {
        return null
      }
      // Daqui em diante quem chama tem a chave: o que for recusado é contado.
      if (hook.paused || this.full(hook)) return this.refused(hook)
      // "Desligada" vale para tudo o que a roda sozinha, e não só para o horário.
      if (!(await this.enabled(hook.automationId))) return this.refused(hook)
      return (text) => this.inTurn(() => this.take(hook, text))
    }
  }

  private refused(hook: Hook): null {
    this.newDay(hook)
    hook.refused++
    this.saveSoon()
    return null
  }

  private newDay(hook: Hook): void {
    if (hook.day !== today()) Object.assign(hook, { day: today(), accepted: 0, refused: 0 })
  }

  private full(hook: Hook): boolean {
    this.newDay(hook)
    hook.calls = hook.calls.filter((at) => at > Date.now() - HOUR_MS)
    return hook.calls.length >= HOUR_LIMIT || hook.accepted >= DAY_LIMIT
  }

  private async take(hook: Hook, raw: string | null): Promise<boolean> {
    const no = (): boolean => (this.refused(hook), false)
    if (raw === null || raw.length > TEXT_LIMIT) return no()
    // O dono pode ter desligado, ou a hora enchido, enquanto o texto chegava.
    if (!hook.on || this.full(hook)) return no()
    await this.check(hook)
    if (hook.paused || !hook.seal || !(await this.enabled(hook.automationId))) return no()
    const run = await this.hooks.engine
      .runFromOutside(hook.automationId, clean(raw).trim(), hook.seal.content.print)
      .catch(() => null)
    if (!run) return no()
    hook.accepted++
    hook.calls.push(Date.now())
    await save()
    this.hooks.changed()
    return true
  }

  private async enabled(id: string): Promise<boolean> {
    const found = (await loadAutomations()).find((a) => a.id === id)
    // Sem horário a chave não aparece na tela, e o dono não teria como ligar.
    return found !== undefined && (found.enabled || found.trigger.kind === 'manual')
  }

  /** Recusas podem ser muitas: gravam juntas. */
  private saveSoon(): void {
    this.saving ??= setTimeout(() => {
      this.saving = null
      void save().catch((err) => console.error('Falha ao gravar as chamadas de fora:', err))
      this.hooks.changed()
    }, 1000)
  }

  // ---- O sim vale para o que o dono viu --------------------------------------------------------

  /** Confere uma automação; pausa e avisa se ela não é mais a que o dono leu. */
  private async check(hook: Hook): Promise<void> {
    if (!hook.on || hook.paused || !hook.seal) return
    const automation = (await loadAutomations()).find((a) => a.id === hook.automationId)
    if (!automation) {
      Object.assign(hook, { on: false, seal: null, calls: [] })
      await save()
      return
    }
    const now = await outsideSeal(automation)
    // `paused`: outra conferência pode ter terminado enquanto esta lia os arquivos.
    if (hook.paused || now.print === hook.seal.print) return
    const was = hook.seal
    const what: WebhookPause['what'] =
      hook.name !== automation.name || digest(was.content.steps) !== digest(now.content.steps)
        ? 'automation'
        : digest(was.sites) !== digest(now.sites)
          ? 'sites'
          : digest(was.content.skills) !== digest(now.content.skills)
            ? 'skill'
            : 'mail'
    const by = what === 'automation' || what === 'sites' ? (automation.updatedBy ?? '') : ''
    hook.paused = { at: Date.now(), what, by }
    hook.name = automation.name
    await save()
    this.hooks.notify(
      'Chamadas de fora pausadas',
      `"${automation.name}" mudou. Leia o que mudou na automação para voltar a receber.`
    )
    this.hooks.changed()
  }

  /** Chamado a cada mudança nas automações, e de tempos em tempos. */
  async review(): Promise<void> {
    const { tunnel, hooks } = await load()
    this.address = tunnel.address
    const before = hooks.filter((h) => h.on).length
    for (const hook of hooks) await this.check(hook)
    if (hooks.filter((h) => h.on).length !== before) await this.sync()
  }

  /** Ao começar e ao seguir depois de uma aprovação: é o que o dono autorizou, e não foi desligado. */
  async mayStart(run: AutomationRun): Promise<boolean> {
    const hook = (await load()).hooks.find((h) => h.automationId === run.automationId)
    if (!hook || !(await this.enabled(run.automationId))) return false
    await this.check(hook)
    return hook.on && !hook.paused && !isOff(keyOf(hook.automationId)) && hook.seal?.content.print === run.outside
  }

  // ---- A tela ------------------------------------------------------------------------------------

  private async automation(id: string): Promise<Automation> {
    const found = (await loadAutomations()).find((a) => a.id === id)
    if (!found) throw new Error('Esta automação não existe mais.')
    if (isOff(powerKey.one('automation', id))) {
      throw new Error('Esta automação está desligada por segurança. Confira antes.')
    }
    return found
  }

  private async hook(id: string): Promise<Hook> {
    const found = (await load()).hooks.find((h) => h.automationId === id)
    if (!found?.on) throw new Error('As chamadas de fora desta automação estão desligadas.')
    return found
  }

  async state(id: string): Promise<WebhookState> {
    const { tunnel, hooks } = await load()
    const hook = hooks.find((h) => h.automationId === id)
    const live = hook?.on ? hook : null
    const counted = hook?.day === today() ? hook : null
    return {
      on: live !== null,
      address: tunnel.address ? this.urlOf(tunnel.address, live) : null,
      createdAt: live?.createdAt ?? null,
      paused: live?.paused ?? null,
      today: { accepted: counted?.accepted ?? 0, refused: counted?.refused ?? 0 }
    }
  }

  private urlOf(address: string, hook: Hook | null): string {
    return `https://${address}${hook ? `/chamada/${hook.id}` : ''}`
  }

  async content(id: string): Promise<WebhookContent> {
    const automation = await this.automation(id)
    const seal = await outsideSeal(automation)
    const before = (await load()).hooks.find((h) => h.automationId === id && h.on)?.seal
    const changes = before ? changesBetween(before.content, seal.content) : []
    if (before && digest(before.sites) !== digest(seal.sites)) {
      changes.push({ label: 'Sites com a sua conta', before: siteText(before.sites), after: siteText(seal.sites) })
    }
    return {
      print: seal.print,
      changes,
      problems: problemsOf(automation),
      parts: [
        { label: 'Automação', text: automation.name },
        ...(await contentParts(automation.projectId, seal.content))
      ]
    }
  }

  /** O conteúdo de agora, se ainda é o que está na tela do dono. */
  private async shown(id: string, print: unknown): Promise<{ automation: Automation; seal: OutsideSeal }> {
    const automation = await this.automation(id)
    const [problem] = problemsOf(automation)
    if (problem) throw new Error(problem)
    const seal = await outsideSeal(automation)
    if (seal.print !== print) throw new Error('A automação mudou enquanto você lia. Veja outra vez.')
    return { automation, seal }
  }

  async turnOn(id: string, print: unknown): Promise<WebhookKey> {
    const { automation, seal } = await this.shown(id, print)
    const { tunnel, hooks } = await load()
    if (!tunnel.address) throw new Error('Prepare o endereço em Conectores primeiro.')
    const key = token(32)
    const old = hooks.find((h) => h.automationId === id)
    const hook: Hook = {
      automationId: id,
      projectId: automation.projectId,
      name: automation.name,
      on: true,
      id: token(16),
      hash: hashOf(key),
      createdAt: Date.now(),
      seal,
      paused: null,
      day: old?.day ?? today(),
      accepted: old?.accepted ?? 0,
      refused: old?.refused ?? 0,
      calls: old?.calls ?? []
    }
    decided(keyOf(id))
    if (old) hooks[hooks.indexOf(old)] = hook
    else hooks.push(hook)
    await save()
    await this.sync()
    return { address: this.urlOf(tunnel.address, hook), key }
  }

  /** O dono leu o que mudou. A chave continua a mesma. */
  async confirm(id: string, print: unknown): Promise<void> {
    const hook = await this.hook(id)
    const { automation, seal } = await this.shown(id, print)
    Object.assign(hook, { seal, paused: null, name: automation.name })
    await save()
    this.hooks.changed()
  }

  async swapKey(id: string): Promise<WebhookKey> {
    const hook = await this.hook(id)
    const key = token(32)
    Object.assign(hook, { hash: hashOf(key), createdAt: Date.now() })
    await save()
    this.hooks.changed()
    return { address: this.urlOf((await load()).tunnel.address, hook), key }
  }

  /** Na hora, sem perguntar. A que já está rodando termina; a que espera a vez não começa. */
  async turnOff(id: string): Promise<void> {
    const hook = (await load()).hooks.find((h) => h.automationId === id)
    if (!hook) return
    decided(keyOf(id))
    Object.assign(hook, { on: false, hash: '', id: '', seal: null, paused: null })
    await save()
    await this.sync()
  }

  async tunnel(): Promise<TunnelState> {
    const { tunnel, hooks } = await load()
    const names = new Map((await projects.list()).projects.map((p) => [p.id, p.name]))
    return {
      address: tunnel.address || null,
      file: tunnel.file,
      program: findTunnelProgram() !== null,
      status: tunnelStatus(),
      using: hooks
        .filter((h) => h.on)
        .map((h) => ({
          projectId: h.projectId,
          automationId: h.automationId,
          name: h.name,
          project: names.get(h.projectId) ?? ''
        }))
    }
  }

  async setTunnel(rawAddress: unknown, rawFile: unknown): Promise<void> {
    const address = String(rawAddress ?? '').trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/$/, '')
    const file = String(rawFile ?? '').trim()
    const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
    if (address.length > 253 || !new RegExp(`^(?:${label}\\.)+[a-z][a-z0-9-]*[a-z0-9]$`).test(address)) {
      throw new Error('Escreva só o endereço, como chamadas.seusite.com.br')
    }
    if (!isAbsolute(file) || /^[\\/]{2}/.test(file) || tunnelIdOf(file) === null) {
      throw new Error('Escolha o arquivo do túnel: um .json com o número dele no nome.')
    }
    if (!existsSync(file)) throw new Error('Este arquivo não existe mais. Escolha outra vez.')
    const { tunnel } = await load()
    decided(keyOf('tunnel'))
    Object.assign(tunnel, { address, file })
    this.address = address
    await save()
    await this.sync()
  }

  /** Sem endereço, nada chega. As automações continuam ligadas para quando ele voltar. */
  async removeTunnel(): Promise<void> {
    const { tunnel } = await load()
    decided(keyOf('tunnel'))
    Object.assign(tunnel, { address: '', file: '' })
    this.address = ''
    await save()
    await this.sync()
  }
}
