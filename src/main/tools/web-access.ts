// Quem pode usar as contas do dono no navegador (regra S18, letras c, d e e).
//
// - Numa conversa, cada endereço exato pede um cartão que o bypass não aprova: um para ler,
//   outro para mexer. Vale até a conversa ser fechada ou o app reiniciar; nada vai para o disco.
// - O CEO não pede para ler. Para mexer, pede como os outros.
// - Uma automação roda sem ninguém olhando: não há a quem pedir. Usa só os sites que o dono
//   marcou nela, na tela; nenhuma ferramenta de agente muda essa lista.
// - O que o dono desliga vale na hora: tudo é conferido a cada uso.
import * as projectSettings from '../projects/settings'
import { need } from './project'
import type { Caller } from './server'
import { modes } from './state'
import type { Access, Level } from './web'

/** Autorizações do dono: sessão → endereço exato → até onde. */
const grants = new Map<string, Map<string, Level>>()
/** O que uma execução pode usar agora. `off`: há sites marcados, mas não valem nela. */
export interface RunSites {
  sites: string[]
  /** 'changed': a automação mudou e o dono não confirmou. 'foreign': texto de agente entrou nela. */
  off?: 'changed' | 'foreign'
}

const OFF: Record<NonNullable<RunSites['off']>, string> = {
  changed:
    'A automação mudou depois que o dono marcou os sites com as contas dele, e ele ainda não confirmou. Até lá ela não usa as contas.',
  foreign:
    'Esta execução traz um texto escrito por agente que o dono não leu, então ela não usa as contas dele.'
}

/** Passos de automação rodando: sessão → os sites marcados pelo dono, lidos na hora. */
const automations = new Map<string, () => Promise<RunSites>>()
/** Cartões abertos: dois pedidos iguais ao mesmo tempo viram um cartão só. */
const asking = new Map<string, Promise<void>>()

/** O passo de automação começou: as contas valem só nos sites que o dono marcou. */
export function registerAutomation(owner: string, sites: () => Promise<RunSites>): void {
  automations.set(owner, sites)
}

/** A sessão terminou: as autorizações dela acabam. */
export function forget(owner: string): void {
  grants.delete(owner)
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
    const sites = automations.get(owner)
    if (sites) return (await sites()).sites.includes(host)
    return granted(host) !== undefined || (await isCeo(caller))
  }

  const ask = async (host: string, level: Level, what: string, signal: AbortSignal) => {
    const rest =
      level === 'read'
        ? 'Se você permitir, ele abre e lê este endereço com as contas em que você entrou, até esta conversa ser fechada. Para clicar ou escrever, ele pede de novo.'
        : 'Se você permitir, ele clica, escreve e escolhe neste endereço com as suas contas, sem pedir de novo, até esta conversa ser fechada.'
    const { agents } = need()
    const id = agents.conversationOfSession(owner)
    const name = (await agents.list(projectId)).find((c) => c.id === id)?.name ?? caller.actor
    const answer = await agents.askOwner(
      owner,
      `${name} quer ${level === 'read' ? 'ler' : 'mexer em'} ${host} com as suas contas`,
      `${what}\n\n${rest}`,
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
  }

  return {
    mayRead,
    async require(host, level, what, signal) {
      if (!host) throw new Error('Esta página não tem um endereço que o dono possa aprovar.')
      if (!(await accountsAllowed(projectId))) {
        throw new Error('O uso das contas do dono está desligado no app ou bloqueado neste projeto. Só ele libera.')
      }
      const sites = automations.get(owner)
      if (sites) {
        const { sites: marked, off } = await sites()
        if (off) throw new Error(`${OFF[off]} Sem as contas (sem com_contas), dá para abrir ${host}.`)
        if (marked.includes(host)) return
        throw new Error(
          `Esta automação não pode usar as contas em ${host}. O dono marca os sites dela na aba Automações, no gatilho, em "Sites com as contas". Sem as contas (sem com_contas), dá para abrir.`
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
