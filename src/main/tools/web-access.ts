// Quem pode usar as contas do dono no navegador (regra S18, letras c, d e e).
//
// - Numa conversa, cada endereço exato pede um cartão que o bypass não aprova: um para ler,
//   outro para mexer. Vale até a conversa ser fechada ou o app reiniciar; nada vai para o disco.
// - O CEO não pede para ler. Para mexer, pede como os outros.
// - Uma automação roda sem ninguém olhando: não há a quem pedir. Usa só os sites que o dono
//   marcou nela, na tela; nenhuma ferramenta de agente muda essa lista.
// - Sem as contas (S29): quem não tem bypass nem é o CEO pede na primeira vez em cada site. O sim
//   vale naquela conversa até "Parar todos" ou o app fechar.
// - O que o dono desliga vale na hora: tudo é conferido a cada uso.
import { isIP } from 'node:net'
import { SITE_LEVELS, type WebSite } from '../../shared/automation'
import * as projectSettings from '../projects/settings'
import { isInternal, LOOPBACK } from './net-guard'
import { need } from './project'
import type { Caller } from './server'
import { modes } from './state'
import type { Access, Gate, Level } from './web'

let changed: () => void = () => undefined

/** Avisado quando os sites liberados em alguma conversa mudam (para a tela). */
export function setChanged(listener: () => void): void {
  changed = listener
}

/** Autorizações do dono: sessão → endereço exato → até onde. */
const grants = new Map<string, Map<string, Level>>()
/** O que uma execução pode usar agora. `off`: há sites marcados, mas não valem nela. */
export interface RunSites {
  sites: WebSite[]
  /** 'changed': a automação mudou e o dono não confirmou. 'foreign': texto de agente entrou nela. */
  off?: 'changed' | 'foreign'
}

const OFF: Record<NonNullable<RunSites['off']>, string> = {
  changed:
    'A automação mudou depois que o dono marcou os sites com as contas dele, e ele ainda não confirmou. Até lá ela não usa as contas.',
  foreign:
    'Esta execução traz um texto (orientação ou card) que pode ter sido escrito por agente e o dono não confirmou, então ela não usa as contas dele.'
}

/** Passo de automação rodando: os sites marcados pelo dono, lidos na hora, e o histórico dele. */
interface StepOwner {
  sites(): Promise<RunSites>
  say(text: string): void
}

const automations = new Map<string, StepOwner>()
/** Cartões abertos: dois pedidos iguais ao mesmo tempo viram um cartão só. */
const asking = new Map<string, Promise<void>>()

/** O passo de automação começou: as contas valem só nos sites que o dono marcou. */
export function registerAutomation(
  owner: string,
  sites: () => Promise<RunSites>,
  say: (text: string) => void = () => undefined
): void {
  automations.set(owner, { sites, say })
}

/** Os sites que o dono liberou nesta sessão. */
export function sitesOf(owner: string | null): WebSite[] {
  return [...(grants.get(owner ?? '') ?? [])].map(([host, level]) => ({ host, level }))
}

/** O dono retirou um site: `mayRead` e `require` conferem a cada uso, então vale já. */
export function revoke(owner: string | null, host: string): void {
  if (grants.get(owner ?? '')?.delete(host)) changed()
}

const said = new Map<string, number>()

/** Uma linha para o dono, na conversa ou no histórico da execução. A mesma, 1 vez por minuto. */
export async function tell(caller: Caller, text: string): Promise<void> {
  const key = `${caller.owner}\n${text}`
  if (Date.now() - (said.get(key) ?? 0) < 60_000) return
  if (said.size > 500) said.clear()
  said.set(key, Date.now())
  const step = automations.get(caller.owner)
  if (step) return step.say(text)
  const { agents } = need()
  const id = agents.conversationOfSession(caller.owner)
  if (id) await agents.addNote(caller.projectId, id, text)
}

/** Sites abertos sem as contas, com o sim do dono: projeto → conversa → endereço exato. */
const opened = new Map<string, Map<string, Set<string>>>()

/** "Parar todos": os sins para sites públicos deste projeto acabam. */
export function forgetPublic(projectId: string): void {
  opened.delete(projectId)
}

/**
 * Quem pode abrir um site sem as contas (S29). Um passo de automação não pergunta: ninguém está
 * olhando, e a automação já é do dono.
 */
export function publicGateOf(caller: Caller): Gate {
  const { owner, projectId } = caller
  const self = async () => {
    const { agents } = need()
    const id = agents.conversationOfSession(owner)
    return (await agents.list(projectId)).find((c) => c.id === id)
  }
  const mayRead = async (host: string): Promise<boolean> => {
    const name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '')
    // Deste computador e da rede interna quem decide é a trava de rede: não há sim do dono que abra.
    if (LOOPBACK.test(name) || (isIP(name) !== 0 && isInternal(name))) return true
    if (automations.has(owner)) return true
    const me = await self()
    if (!me) return false
    return me.bypass || me.ceo || opened.get(projectId)?.get(me.id)?.has(host) === true
  }
  return {
    mayRead,
    async require(host, what, signal) {
      if (!host) throw new Error('Esta página não tem um endereço que o dono possa aprovar.')
      if (await mayRead(host)) return
      const me = await self()
      if (!me) throw new Error('Só uma conversa pode pedir ao dono para abrir um site.')
      const key = `site\n${owner}\n${host}`
      const ask = async (): Promise<void> => {
        const answer = await need().agents.askOwner(
          owner,
          `${me.name} quer abrir ${host}`,
          `${what}\n\nSem as suas contas. Vale para este site, nesta conversa, até você usar "Parar todos" ou fechar o app.`,
          signal
        )
        if (answer === 'denied') {
          throw new Error(`O dono negou abrir ${host}. Não tente de novo sem ele pedir.`)
        }
        if (answer === 'cancelled') {
          throw new Error('O pedido foi cancelado antes de o dono responder. Nada foi aberto.')
        }
        const mine = opened.get(projectId) ?? new Map<string, Set<string>>()
        mine.set(me.id, (mine.get(me.id) ?? new Set()).add(host))
        opened.set(projectId, mine)
      }
      const open = asking.get(key) ?? ask().finally(() => asking.delete(key))
      asking.set(key, open)
      await open
    }
  }
}

/** A sessão terminou: as autorizações dela acabam. */
export function forget(owner: string): void {
  if (grants.delete(owner)) changed()
  automations.delete(owner)
}

/** As contas estão ligadas no app e liberadas neste projeto? */
export async function accountsAllowed(projectId: string): Promise<boolean> {
  return (await modes()).accounts && (await projectSettings.allows(projectId, 'web'))
}

async function isCeo(caller: Caller): Promise<boolean> {
  const { agents } = need()
  const id = agents.conversationOfSession(caller.owner)
  return id !== null && (await agents.list(caller.projectId)).find((c) => c.id === id)?.ceo === true
}

export function accessOf(caller: Caller): Access {
  const { owner, projectId } = caller
  const granted = (host: string): Level | undefined => grants.get(owner)?.get(host)

  const mayRead = async (host: string): Promise<boolean> => {
    if (!(await accountsAllowed(projectId))) return false
    const step = automations.get(owner)
    if (step) return (await step.sites()).sites.some((s) => s.host === host)
    return granted(host) !== undefined || (await isCeo(caller))
  }

  const ask = async (host: string, level: Level, what: string, signal: AbortSignal) => {
    const { agents } = need()
    const id = agents.conversationOfSession(owner)
    const self = (await agents.list(projectId)).find((c) => c.id === id)
    const name = self?.name ?? caller.actor
    const detail = [
      level === 'read'
        ? `${what}\n\nSó para ler. Vale para este endereço, nesta conversa.`
        : `Vai poder clicar, escrever e escolher, como se fosse você. Vale para este endereço, nesta conversa.\n\nComeça por: ${what}`,
      ...(self?.bypass ? ['O bypass não vale para as suas contas.'] : [])
    ].join('\n\n')
    const answer = await agents.askOwner(
      owner,
      `${name} quer ${level === 'read' ? 'ver' : 'mexer em'} ${host} com a sua conta`,
      detail,
      signal
    )
    if (answer === 'denied') {
      throw new Error(`O dono negou o uso das contas em ${host}. Não tente de novo sem ele pedir.`)
    }
    if (answer === 'cancelled') {
      throw new Error('O pedido foi cancelado antes de o dono responder. Nada foi feito.')
    }
    const mine = grants.get(owner) ?? new Map<string, Level>()
    // Ler e mexer podem estar abertos juntos: o menor não rebaixa o maior.
    if (mine.get(host) !== 'act') mine.set(host, level)
    grants.set(owner, mine)
    changed()
  }

  return {
    mayRead,
    async require(host, level, what, signal) {
      if (!host) throw new Error('Esta página não tem um endereço que o dono possa aprovar.')
      if (!(await accountsAllowed(projectId))) {
        throw new Error('O uso das contas do dono está desligado no app ou bloqueado neste projeto. Só ele libera.')
      }
      const step = automations.get(owner)
      if (step) {
        const { sites, off } = await step.sites()
        const marked = sites.find((s) => s.host === host)
        if (marked && (level === 'read' || marked.level === 'act')) return
        if (off) {
          await tell(caller, `Não usou a sua conta em ${host}. ${OFF[off]}`)
          throw new Error(`${OFF[off]} Sem as contas (sem com_contas), dá para abrir ${host}.`)
        }
        const where = 'na aba Automações, no gatilho, em "Sites com a sua conta"'
        if (marked) {
          await tell(caller, `Não mexeu em ${host} com a sua conta: ele está em "${SITE_LEVELS.read}".`)
          throw new Error(
            `Nesta automação, ${host} está só para ler: não dá para clicar, escrever nem escolher. O dono muda ${where}.`
          )
        }
        await tell(caller, `Não usou a sua conta em ${host}: ele não está nos sites desta automação.`)
        throw new Error(
          `Esta automação não pode usar as contas em ${host}. O dono marca os sites dela ${where}. Sem as contas (sem com_contas), dá para abrir.`
        )
      }
      if (granted(host) === 'act' || granted(host) === level) return
      if (level === 'read' && (await isCeo(caller))) return
      const key = `${owner}\n${host}\n${level}`
      const open =
        asking.get(key) ?? ask(host, level, what, signal).finally(() => asking.delete(key))
      asking.set(key, open)
      await open
    }
  }
}
