// MCPs cadastrados no The Tree, em <dados do app>/mcp-servers.json.
//
// O arquivo não tem nenhum segredo: valores marcados como secretos (variáveis de um
// MCP local, cabeçalhos de um remoto) ficam criptografados no cofre (secrets.ts) com
// o nome mcp:<id>:env:<NOME> ou mcp:<id>:header:<Nome>. Eles só são lidos na hora de
// montar a configuração de um agente ou de testar, e nunca voltam para a tela.
//
// Remover um MCP só o tira do app (e apaga os segredos dele): nada é desinstalado do
// computador.
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  MCP_NAME_PATTERN,
  RESERVED_MCP_NAMES,
  type McpApproval,
  type McpDraft,
  type McpEntryDraft,
  type McpEntryInfo,
  type McpKind,
  type McpServerInfo,
  type McpTransport
} from '../../shared/mcp'
import { powerKey } from '../../shared/integrity'
import { closeAll, decided, forget, isOff, openAll, type Power } from '../integrity/seal'
import { bindSecret, getSecret, hasSecret, removeSecret, removeSecretsWithPrefix, setSecret } from '../secrets'

interface StoredEntry {
  name: string
  secret: boolean
  /** Só para valores não secretos. */
  value?: string
}

interface StoredServer {
  id: string
  title: string
  name: string
  kind: McpKind
  command: string
  args: string[]
  env: StoredEntry[]
  url: string
  transport: McpTransport
  headers: StoredEntry[]
  approval: McpApproval
  toolCount: number | null
  createdAt: number
}

/** MCP pronto para entregar a um agente, com os segredos já lidos (só em memória). */
export type ResolvedMcp = {
  id: string
  title: string
  name: string
  approval: McpApproval
} & (
  | { kind: 'local'; command: string; args: string[]; env: Record<string, string> }
  | { kind: 'remote'; url: string; transport: McpTransport; headers: Record<string, string> }
)

type Field = 'env' | 'header'

const secretName = (id: string, field: Field, name: string): `mcp:${string}` =>
  `mcp:${id}:${field}:${name}`

let cache: StoredServer[] | null = null

const powersOf = (s: StoredServer): Power[] => {
  // Quantas ferramentas o último teste achou não dá poder.
  const { toolCount: _count, ...value } = s
  return [{ key: powerKey.one('mcp', s.id), kind: 'mcp', value, projectId: null, name: s.title }]
}

export async function powerOf(id: string): Promise<Power | undefined> {
  const found = (await load()).find((s) => s.id === id)
  return found && powersOf(found)[0]
}

export const reseal = (): Promise<void> => serial(async () => save(await load()))

/** Primeira abertura da 0.1.8: cada chave passa a valer só para o programa ou endereço de agora. */
export async function bindSecrets(): Promise<void> {
  for (const s of await load()) {
    for (const e of s.env) if (e.secret) await bindSecret(secretName(s.id, 'env', e.name), targetOf(s))
    for (const e of s.headers) {
      if (e.secret) await bindSecret(secretName(s.id, 'header', e.name), targetOf(s))
    }
  }
}

/** Programa ou endereço que recebe as chaves: elas só valem para ele. */
const targetOf = (s: Pick<StoredServer, 'kind' | 'command' | 'args' | 'url'>): string =>
  s.kind === 'local' ? JSON.stringify([s.command, s.args]) : s.url

function storeFile(): string {
  return join(app.getPath('userData'), 'mcp-servers.json')
}

async function load(): Promise<StoredServer[]> {
  if (cache) return cache
  try {
    const parsed = JSON.parse(await readFile(storeFile(), 'utf8')) as unknown
    cache = openAll(Array.isArray(parsed) ? (parsed as StoredServer[]) : [], powersOf)
  } catch (err) {
    // Arquivo ainda não existe: nenhum MCP. Qualquer outro erro sobe, para não gravar
    // por cima de uma lista que não conseguimos ler.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    cache = []
  }
  return cache
}

async function save(list: StoredServer[]): Promise<void> {
  const file = storeFile()
  await mkdir(join(file, '..'), { recursive: true })
  const temp = `${file}.tmp`
  const { items, done } = closeAll(list, powersOf)
  await writeFile(temp, JSON.stringify(items, null, 2), 'utf8')
  await rename(temp, file)
  cache = list
  done()
}

// Uma alteração por vez: duas ao mesmo tempo leriam a mesma lista e a segunda
// gravação apagaria a primeira.
let queue: Promise<unknown> = Promise.resolve()

function serial<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work)
  queue = run.catch(() => undefined)
  return run
}

async function toInfo(server: StoredServer, saved: Set<string>): Promise<McpServerInfo> {
  const entry =
    (field: Field) =>
    (e: StoredEntry): McpEntryInfo => ({
      name: e.name,
      secret: e.secret,
      value: e.secret ? '' : (e.value ?? ''),
      saved: e.secret && saved.has(secretName(server.id, field, e.name))
    })
  let addressChanged = false
  for (const [field, entries] of [
    ['env', server.env],
    ['header', server.headers]
  ] as const) {
    for (const e of entries) {
      const key = secretName(server.id, field, e.name)
      if (e.secret && !saved.has(key) && (await hasSecret(key))) addressChanged = true
    }
  }
  return {
    id: server.id,
    title: server.title,
    name: server.name,
    kind: server.kind,
    command: server.command,
    args: server.args,
    env: server.env.map(entry('env')),
    url: server.url,
    transport: server.transport,
    headers: server.headers.map(entry('header')),
    approval: server.approval,
    toolCount: server.toolCount,
    addressChanged
  }
}

/** Quais segredos de MCP existem (sem ler o valor). */
async function savedSecrets(list: StoredServer[]): Promise<Set<string>> {
  const names = new Set<string>()
  for (const server of list) {
    for (const [field, entries] of [
      ['env', server.env],
      ['header', server.headers]
    ] as const) {
      for (const e of entries) {
        if (!e.secret) continue
        const key = secretName(server.id, field, e.name)
        if (await hasSecret(key, targetOf(server))) names.add(key)
      }
    }
  }
  return names
}

export async function list(): Promise<McpServerInfo[]> {
  const servers = await load()
  const saved = await savedSecrets(servers)
  return Promise.all(servers.map((s) => toInfo(s, saved)))
}

export async function get(id: string): Promise<McpServerInfo | undefined> {
  return (await list()).find((s) => s.id === id)
}

// ---- Validação --------------------------------------------------------------------

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

const text = (value: unknown, max = 2000): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

/** Confere o formulário e devolve uma versão limpa; erros em português, dizendo o que fazer. */
function validate(input: unknown, others: StoredServer[]): McpDraft {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<McpDraft>
  const title = text(raw.title, 80)
  if (!title) throw new Error('Dê um nome ao MCP.')
  const name = text(raw.name, 40)
  if (!MCP_NAME_PATTERN.test(name)) {
    throw new Error('O nome interno só pode ter letras minúsculas, números, "-" e "_" (até 40).')
  }
  if (RESERVED_MCP_NAMES.includes(name)) {
    throw new Error(`O nome interno "${name}" é do próprio app. Escolha outro.`)
  }
  if (others.some((s) => s.name === name)) {
    throw new Error(`Já existe um MCP com o nome interno "${name}". Escolha outro.`)
  }
  const kind: McpKind = raw.kind === 'remote' ? 'remote' : 'local'
  const approval: McpApproval = raw.approval === 'allow' ? 'allow' : 'ask'

  const cleanEntries = (value: unknown, field: Field): McpEntryDraft[] => {
    const list = Array.isArray(value) ? (value as Partial<McpEntryDraft>[]) : []
    const seen = new Set<string>()
    const out: McpEntryDraft[] = []
    for (const e of list) {
      const entryName = text(e?.name, 200)
      const entryValue = typeof e?.value === 'string' ? e.value.slice(0, 10_000) : ''
      if (!entryName && !entryValue) continue // linha vazia do formulário
      const label = field === 'env' ? 'a variável' : 'o cabeçalho'
      if (!entryName) throw new Error(`Falta o nome de ${label} com valor preenchido.`)
      if (!(field === 'env' ? ENV_NAME : HEADER_NAME).test(entryName)) {
        throw new Error(
          field === 'env'
            ? `O nome da variável "${entryName}" é inválido: use letras, números e "_", sem espaços.`
            : `O nome do cabeçalho "${entryName}" é inválido: use letras, números e "-", sem espaços.`
        )
      }
      const key = field === 'header' ? entryName.toLowerCase() : entryName
      if (seen.has(key)) throw new Error(`"${entryName}" aparece duas vezes. Deixe só um.`)
      seen.add(key)
      if (/[\r\n]/.test(entryValue)) throw new Error(`O valor de "${entryName}" não pode ter quebra de linha.`)
      out.push({ name: entryName, value: entryValue, secret: e?.secret !== false, saved: e?.saved === true })
    }
    return out
  }

  if (kind === 'local') {
    const command = text(raw.command, 1000)
    if (!command) throw new Error('Informe o comando que inicia o MCP (ex.: npx).')
    if (/[\r\n]/.test(command)) throw new Error('O comando não pode ter quebra de linha.')
    const args = (Array.isArray(raw.args) ? raw.args : [])
      .filter((a): a is string => typeof a === 'string')
      .map((a) => a.slice(0, 2000))
    return {
      title,
      name,
      kind,
      command,
      args,
      env: cleanEntries(raw.env, 'env'),
      url: '',
      transport: 'http',
      headers: [],
      approval
    }
  }

  const url = text(raw.url, 2000)
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('O endereço do MCP é inválido. Ele começa com https://')
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && LOCAL_HOSTS.has(parsed.hostname))) {
    throw new Error(
      'Use um endereço https:// (http:// só vale para localhost ou 127.0.0.1, neste computador).'
    )
  }
  return {
    title,
    name,
    kind,
    command: '',
    args: [],
    env: [],
    url: parsed.toString(),
    transport: raw.transport === 'sse' ? 'sse' : 'http',
    headers: cleanEntries(raw.headers, 'header'),
    approval
  }
}

// ---- Gravar e remover ---------------------------------------------------------------

/** Cria (sem id) ou altera um MCP. Secreto vazio que já estava guardado continua guardado. */
export function upsert(input: unknown): Promise<McpServerInfo> {
  return serial(async () => {
    const servers = await load()
    const id = typeof (input as McpDraft)?.id === 'string' ? (input as McpDraft).id! : null
    const current = id ? servers.find((s) => s.id === id) : undefined
    if (id && !current) throw new Error('Este MCP não existe mais.')
    const draft = validate(
      input,
      servers.filter((s) => s.id !== id)
    )
    const serverId = current?.id ?? randomUUID()

    // Segredos: novos valores vão para o cofre; os que deixaram de existir (ou de ser
    // secretos) saem dele. Um secreto sem valor só vale se já estava guardado.
    const plan: { set: [`mcp:${string}`, string][]; remove: `mcp:${string}`[] } = {
      set: [],
      remove: []
    }
    const stored = async (field: Field, entries: McpEntryDraft[]): Promise<StoredEntry[]> => {
      const out: StoredEntry[] = []
      for (const e of entries) {
        const key = secretName(serverId, field, e.name)
        if (!e.secret) {
          out.push({ name: e.name, secret: false, value: e.value })
          plan.remove.push(key)
          continue
        }
        if (e.value) plan.set.push([key, e.value])
        else if (current && targetOf(current) !== targetOf(draft)) {
          throw new Error(`Você mudou o endereço. Digite de novo o valor de "${e.name}".`)
        } else if (!current || !(await hasSecret(key, targetOf(current)))) {
          throw new Error(`Preencha o valor de "${e.name}" (ou desmarque "secreto" se ele for vazio).`)
        }
        out.push({ name: e.name, secret: true })
      }
      const before = field === 'env' ? (current?.env ?? []) : (current?.headers ?? [])
      for (const old of before) {
        if (old.secret && !out.some((e) => e.secret && e.name === old.name)) {
          plan.remove.push(secretName(serverId, field, old.name))
        }
      }
      return out
    }

    const next: StoredServer = {
      id: serverId,
      title: draft.title,
      name: draft.name,
      kind: draft.kind,
      command: draft.command,
      args: draft.args,
      env: await stored('env', draft.env),
      url: draft.url,
      transport: draft.transport,
      headers: await stored('header', draft.headers),
      approval: draft.approval,
      // Mudou o jeito de iniciar: a contagem antiga de ferramentas já não vale.
      toolCount:
        current &&
        current.command === draft.command &&
        current.url === draft.url &&
        JSON.stringify(current.args) === JSON.stringify(draft.args)
          ? current.toolCount
          : null,
      createdAt: current?.createdAt ?? Date.now()
    }

    for (const [key, value] of plan.set) await setSecret(key, value, targetOf(next))
    for (const key of plan.remove) await removeSecret(key)
    decided(powerKey.one('mcp', serverId))
    await save(current ? servers.map((s) => (s.id === serverId ? next : s)) : [...servers, next])
    return toInfo(next, await savedSecrets([next]))
  })
}

/** Tira o MCP do app e apaga os segredos dele. Nada é desinstalado do computador. */
export function remove(id: string): Promise<void> {
  return serial(async () => {
    const servers = await load()
    await save(servers.filter((s) => s.id !== id))
    await removeSecretsWithPrefix(`mcp:${id}:`)
    forget(id)
  })
}

/** Guarda quantas ferramentas o último teste achou (mostrado no cartão). */
export function setToolCount(id: string, count: number): Promise<void> {
  return serial(async () => {
    const servers = await load()
    if (!servers.some((s) => s.id === id)) return
    await save(servers.map((s) => (s.id === id ? { ...s, toolCount: count } : s)))
  })
}

// ---- Entrega aos agentes ----------------------------------------------------------

async function resolve(server: StoredServer): Promise<ResolvedMcp> {
  const values = async (field: Field, entries: StoredEntry[]): Promise<Record<string, string>> => {
    const out: Record<string, string> = {}
    for (const e of entries) {
      const value = e.secret ? await getSecret(secretName(server.id, field, e.name), targetOf(server)) : e.value
      if (value !== null && value !== undefined) out[e.name] = value
    }
    return out
  }
  const base = { id: server.id, title: server.title, name: server.name, approval: server.approval }
  return server.kind === 'local'
    ? {
        ...base,
        kind: 'local',
        command: server.command,
        args: server.args,
        env: await values('env', server.env)
      }
    : {
        ...base,
        kind: 'remote',
        url: server.url,
        transport: server.transport,
        headers: await values('header', server.headers)
      }
}

/** Um MCP com os segredos lidos, para o teste. */
export async function resolved(id: string): Promise<ResolvedMcp> {
  const server = (await load()).find((s) => s.id === id)
  if (!server) throw new Error('Este MCP não existe mais.')
  if (isOff(powerKey.one('mcp', id))) {
    throw new Error(`${server.title} está desligado até você conferir.`)
  }
  return resolve(server)
}

/**
 * MCPs que o agente recebe: os cadastrados que passam no filtro (o projeto liberou),
 * com os segredos lidos. Só existe em memória, enquanto o agente é iniciado.
 */
export async function resolvedWhere(allowed: (id: string) => Promise<boolean>): Promise<ResolvedMcp[]> {
  const out: ResolvedMcp[] = []
  for (const server of await load()) {
    if (isOff(powerKey.one('mcp', server.id)) || !(await allowed(server.id))) continue
    out.push(await resolve(server))
  }
  return out
}

/** Nomes internos e títulos, para a conversa mostrar "Nome do MCP" em vez de mcp__x__y. */
export async function titles(): Promise<Map<string, string>> {
  return new Map((await load()).map((s) => [s.name, s.title]))
}
