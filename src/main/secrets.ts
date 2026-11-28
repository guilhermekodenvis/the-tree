// Segredos do app: as senhas e chaves dos conectores e as chaves dos MCPs
// cadastrados (mcp:<id>:env:<NOME> e mcp:<id>:header:<Nome>).
// Ficam criptografados com o cofre do sistema (no Windows, DPAPI, ligado à sua conta
// de usuário) em <dados do app>/secrets.json. Nunca são enviados para a interface:
// ela só consegue saber se a chave existe, gravar uma nova ou apagar.
import { app, safeStorage } from 'electron'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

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

export async function hasSecret(name: SecretName): Promise<boolean> {
  return Boolean((await readAll())[name])
}

export async function getSecret(name: SecretName): Promise<string | null> {
  const encrypted = (await readAll())[name]
  if (!encrypted) return null
  return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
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

export async function setSecret(name: SecretName, value: string): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('O cofre do sistema não está disponível; a chave não foi salva.')
  }
  const encrypted = safeStorage.encryptString(value).toString('base64')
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
