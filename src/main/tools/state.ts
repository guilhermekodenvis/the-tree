// Quais conectores de ferramenta estão ligados (Google Maps e Navegador).
// O estado fica em tool-connectors.json; a chave do Google Maps fica criptografada
// no cofre (secrets.ts) e nunca volta para a interface.
import { app } from 'electron'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { powerKey } from '../../shared/integrity'
import { closeAll, decided, isOff, openAll, type Power } from '../integrity/seal'
import type { ToolConnectorId, ToolConnectorStatus } from '../../shared/types'
import { bindSecret, getSecret, hasSecret, removeSecret, setSecret } from '../secrets'
import { accountsHeld, closeAccounts, info as webInfo, shutdownAll as shutdownWeb } from './web'

/** `webPublic` e `webAccounts`: os dois jeitos do Navegador, sem e com as contas do dono. */
type Stored = Partial<Record<ToolConnectorId | 'webPublic' | 'webAccounts', boolean>>

export const TOOL_CONNECTORS: ToolConnectorId[] = ['maps', 'web']
const MAPS_KEY = 'connector:google-maps' as const
const MAPS_SERVER = 'google-maps'

let cache: Stored | null = null

const KEY = powerKey.one('connector', 'tools')
const powersOf = (value: Stored): Power[] => [
  {
    key: KEY,
    kind: 'connector',
    value: Object.values(value).some((on) => on === true) ? value : null,
    projectId: null,
    name: 'Google Maps e Navegador'
  }
]

export const bindSecrets = (): Promise<void> => bindSecret(MAPS_KEY, MAPS_SERVER)
export const powerOf = async (): Promise<Power> => powersOf(await load())[0]
export const reseal = (): Promise<void> => update((current) => current)

/**
 * Até a 0.1.7 eram dois conectores: 'browser' (sem login) e 'web' (com login). Cada um vira um
 * jeito do navegador único, ligado só se já estava: atualizar o app não liga nada.
 */
function migrate(raw: Stored & { browser?: boolean }): Stored {
  const { browser, ...rest } = raw
  if (rest.webPublic !== undefined || rest.webAccounts !== undefined) return rest
  const webPublic = browser === true
  const webAccounts = rest.web === true
  return { ...rest, web: webPublic || webAccounts, webPublic, webAccounts }
}

function storeFile(): string {
  return join(app.getPath('userData'), 'tool-connectors.json')
}

async function load(): Promise<Stored> {
  if (cache) return cache
  try {
    const parsed = JSON.parse(await readFile(storeFile(), 'utf8')) as unknown
    const [opened] = openAll([parsed && typeof parsed === 'object' ? (parsed as Stored) : {}], powersOf)
    cache = migrate(opened)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    cache = {}
  }
  return cache
}

async function save(next: Stored): Promise<void> {
  const file = storeFile()
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.tmp`
  const { items, done } = closeAll([next], powersOf)
  await writeFile(temp, JSON.stringify(items[0], null, 2), 'utf8')
  await rename(temp, file)
  cache = next
  done()
}

// Uma alteração por vez: duas ao mesmo tempo leriam o mesmo estado e a segunda
// gravação apagaria a primeira.
let queue: Promise<unknown> = Promise.resolve()

function update(change: (current: Stored) => Stored): Promise<void> {
  const run = queue.then(async () => save(change(await load())))
  queue = run.catch(() => undefined)
  return run
}

export async function isConnected(id: ToolConnectorId): Promise<boolean> {
  const now = await load()
  return now[id] === true && !isOff(KEY)
}

/** Os jeitos de navegar ligados no app. */
export async function modes(): Promise<{ public: boolean; accounts: boolean }> {
  const now = await load()
  return {
    public: now.web === true && now.webPublic === true && !isOff(KEY),
    accounts: now.web === true && now.webAccounts === true && !isOff(KEY) && !(await accountsHeld())
  }
}

/** Liga ou desliga um jeito. Sem as contas ligadas, as abas que as usam fecham. */
export async function setModes(next: { public: boolean; accounts: boolean }): Promise<void> {
  decided(KEY)
  await update((current) => ({ ...current, webPublic: next.public, webAccounts: next.accounts }))
  if (!next.accounts) await closeAccounts()
}

export async function status(id: ToolConnectorId): Promise<ToolConnectorStatus> {
  const connected = await isConnected(id)
  if (id === 'maps') {
    return { id, connected, detail: connected ? 'Chave de API salva' : null }
  }
  if (id === 'web') {
    if (!connected) return { id, connected, detail: null }
    const now = await webInfo()
    if (now.running === 'visible') {
      return { id, connected, detail: 'Janela aberta para entrar nas contas' }
    }
    return {
      id,
      connected,
      detail: now.accounts.length
        ? `Contas abertas neste navegador: ${now.accounts.join(', ')}`
        : 'Nenhuma conta aberta ainda'
    }
  }
  return { id, connected, detail: null }
}

export async function statusAll(): Promise<ToolConnectorStatus[]> {
  return Promise.all(TOOL_CONNECTORS.map(status))
}

/** Liga o conector. O Google Maps só liga com uma chave (nova ou já salva). */
export async function connect(id: ToolConnectorId, key?: string): Promise<void> {
  if (id === 'maps') {
    const clean = (key ?? '').trim()
    if (clean) await setSecret(MAPS_KEY, clean, MAPS_SERVER)
    else if (!(await hasSecret(MAPS_KEY))) throw new Error('Cole a chave de API do Google Maps.')
  }
  decided(KEY)
  await update((current) => ({
    ...current,
    [id]: true,
    // Conectar o navegador liga os dois jeitos; as contas ainda pedem o dono a cada endereço.
    ...(id === 'web' && !current.web ? { webPublic: true, webAccounts: true } : {})
  }))
}

export async function disconnect(id: ToolConnectorId): Promise<void> {
  await update((current) => {
    const next = { ...current }
    delete next[id]
    return next
  })
  if (id === 'maps') await removeSecret(MAPS_KEY)
  // Desligar fecha o Chrome dos agentes, mas guarda as contas (para apagar há o
  // "Sair de todas as contas").
  if (id === 'web') await shutdownWeb()
}

/** A chave do Google Maps, lida só na hora de pesquisar. */
export async function mapsKey(): Promise<string | null> {
  return getSecret(MAPS_KEY, MAPS_SERVER)
}
