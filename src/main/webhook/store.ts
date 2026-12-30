// webhooks.json: as chamadas de fora de cada automação e o endereço do túnel. Fica fora de
// automations.json de propósito: nenhuma ferramenta de agente lê este arquivo, e o que elas leem
// não diz que ele existe (S15). Da chave, só o resumo criptográfico.
import { app } from 'electron'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ContentSeal, WebSite } from '../../shared/automation'
import { powerKey } from '../../shared/integrity'
import type { WebhookPause } from '../../shared/webhook'
import { closeAll, openAll, type Power } from '../integrity/seal'

/** O conteúdo que o dono autorizou a rodar de fora. */
export interface OutsideSeal {
  /** Impressão de tudo: nome, passos, skills, contas de e-mail e sites. */
  print: string
  content: ContentSeal
  sites: WebSite[]
}

export interface Hook {
  automationId: string
  projectId: string
  name: string
  /** Desligado: a linha fica, sem poder, para um arquivo antigo não religar nada (S21). */
  on: boolean
  /** Parte pública do endereço. */
  id: string
  /** sha256 da chave. */
  hash: string
  createdAt: number
  seal: OutsideSeal | null
  paused: WebhookPause | null
  /** Dia (deste computador) dos contadores. */
  day: string
  accepted: number
  refused: number
  /** Quando entraram as chamadas da última hora. */
  calls: number[]
}

export interface Tunnel {
  address: string
  file: string
}

interface Data {
  tunnel: Tunnel
  hooks: Hook[]
}

const TUNNEL_KEY = powerKey.one('webhook', 'tunnel')

const hookPowers = (h: Hook): Power[] => [
  {
    key: powerKey.one('webhook', h.automationId),
    kind: 'webhook',
    value: h.on
      ? { id: h.id, hash: h.hash, createdAt: h.createdAt, print: h.seal?.print ?? null, paused: h.paused !== null }
      : null,
    projectId: h.projectId,
    name: h.name,
    // O registro sumiu: uma cópia de quando estavam ligadas não pode religar nada sozinha.
    ask: true
  }
]
const tunnelPowers = (t: Tunnel): Power[] => [
  {
    key: TUNNEL_KEY,
    kind: 'webhook',
    value: t.address ? { address: t.address, file: t.file } : null,
    projectId: null,
    name: 'Chamadas de fora'
  }
]

const file = (): string => join(app.getPath('userData'), 'webhooks.json')
let data: Data | null = null
let queue: Promise<void> = Promise.resolve()

export async function load(): Promise<Data> {
  if (data) return data
  let saved: Partial<Data> = {}
  try {
    saved = JSON.parse(await readFile(file(), 'utf8')) as Partial<Data>
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  // Duas leituras ao mesmo tempo: vale a primeira.
  data ??= {
    tunnel: openAll([saved.tunnel ?? { address: '', file: '' }], tunnelPowers)[0],
    hooks: openAll(Array.isArray(saved.hooks) ? saved.hooks : [], hookPowers)
  }
  return data
}

export function save(): Promise<void> {
  const work = queue.then(async () => {
    const now = await load()
    const tunnel = closeAll([now.tunnel], tunnelPowers)
    const hooks = closeAll(now.hooks, hookPowers)
    const temp = `${file()}.tmp`
    await writeFile(temp, JSON.stringify({ tunnel: tunnel.items[0], hooks: hooks.items }), 'utf8')
    await rename(temp, file())
    tunnel.done()
    hooks.done()
  })
  queue = work.catch(() => undefined)
  return work
}

export async function powerOf(id: string): Promise<Power | undefined> {
  const { tunnel, hooks } = await load()
  if (id === 'tunnel') return tunnelPowers(tunnel)[0]
  const found = hooks.find((h) => h.automationId === id)
  return found && hookPowers(found)[0]
}
