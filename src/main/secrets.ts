// Segredos do app: as senhas e chaves dos conectores e as chaves dos MCPs
// cadastrados (mcp:<id>:env:<NOME> e mcp:<id>:header:<Nome>).
// Ficam criptografados com o cofre do sistema (no Windows, DPAPI, ligado à sua conta
// de usuário) em <dados do app>/secrets.json. Nunca são enviados para a interface:
// ela só consegue saber se a chave existe, gravar uma nova ou apagar.
import { app, safeStorage } from 'electron'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isFirst, sealing } from './integrity/seal'

export type SecretName = `connector:${string}` | `mcp:${string}`

/** Segredos de recursos que saíram do app (a chave do Gemini, até a 1.1). */
const RETIRED = ['gemini-api-key']

type Stored = Partial<Record<string, string>>

function file(): string {
  return join(app.getPath('userData'), 'secrets.json')
}

async function readAll(): Promise<Stored> {
  try {
    return JSON.parse(await readFile(file(), 'utf8')) as Stored
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw err
  }
}

async function writeAll(data: Stored): Promise<void> {
  await mkdir(app.getPath('userData'), { recursive: true })
  const temp = `${file()}.tmp`
  await writeFile(temp, JSON.stringify(data), 'utf8')
  await rename(temp, file())
}

// Cada segredo guarda junto, criptografado, o servidor (ou o programa) para o qual foi digitado
// (S21): mudou o destino, ele não é entregue, e o dono digita de novo.
const MARK = 'the-tree:1:'

function unpack(encrypted: string): { value: string; server: string | null } {
  const text = safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
  if (!text.startsWith(MARK)) return { value: text, server: null }
  return JSON.parse(text.slice(MARK.length)) as { value: string; server: string }
}

/** Existe? Com `server`: existe e vale para ele. */
export async function hasSecret(name: SecretName, server?: string): Promise<boolean> {
  if (server !== undefined) return (await getSecret(name, server)) !== null
  return Boolean((await readAll())[name])
}

/** O valor, só para o servidor em que foi digitado; null = não existe, ou é de outro servidor. */
export async function getSecret(name: SecretName, server: string): Promise<string | null> {
  const encrypted = (await readAll())[name]
  if (!encrypted) return null
  const found = unpack(encrypted)
  // De antes da 0.1.8, sem servidor guardado: só vale até a primeira abertura prendê-lo.
  if (found.server === null) return !sealing() || isFirst() ? found.value : null
  return found.server === server ? found.value : null
}

/** Primeira abertura da 0.1.8: prende ao servidor de agora um segredo que ainda não tem um. */
export async function bindSecret(name: SecretName, server: string): Promise<void> {
  const encrypted = (await readAll())[name]
  if (!encrypted) return
  const found = unpack(encrypted)
  if (found.server === null) await setSecret(name, found.value, server)
}

// Uma alteração por vez: duas ao mesmo tempo leriam o mesmo arquivo e a segunda
// gravação apagaria a primeira (um MCP guarda vários segredos de uma vez).
let queue: Promise<unknown> = Promise.resolve()

function change(apply: (data: Stored) => void): Promise<void> {
  const run = queue.then(async () => {
    const data = await readAll()
    apply(data)
    await writeAll(data)
  })
  queue = run.catch(() => undefined)
  return run
}

export async function setSecret(name: SecretName, value: string, server: string): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('O cofre do sistema não está disponível; a chave não foi salva.')
  }
  const encrypted = safeStorage
    .encryptString(MARK + JSON.stringify({ value, server }))
    .toString('base64')
  await change((data) => {
    data[name] = encrypted
  })
}

export async function removeSecret(name: SecretName): Promise<void> {
  await change((data) => {
    delete data[name]
  })
}

/**
 * Apaga segredos de recursos que saíram do app, para não ficar uma chave guardada que
 * nada mais usa. Chamado ao abrir; só grava se houver algo a apagar.
 */
export async function removeRetiredSecrets(): Promise<void> {
  const data = await readAll()
  if (!RETIRED.some((name) => name in data)) return
  await change((current) => {
    for (const name of RETIRED) delete current[name]
  })
}

/** Apaga todos os segredos cujo nome começa com `prefix` (ex.: os de um MCP removido). */
export async function removeSecretsWithPrefix(prefix: `mcp:${string}`): Promise<void> {
  await change((data) => {
    for (const key of Object.keys(data)) if (key.startsWith(prefix)) delete data[key]
  })
}
