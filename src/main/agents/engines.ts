// O "motor" do Claude: o executável do Claude Code que o Agent SDK usa. A lista de
// modelos do Claude vem embutida nele (um modelo novo só aparece numa versão nova do
// Claude Code), então o app o atualiza sozinho, sem esperar uma versão nova do The Tree.
//
// Como: confere no npm (de onde o próprio SDK vem) o pacote do Claude Code para este
// computador (@anthropic-ai/claude-agent-sdk-win32-x64). Versão mais nova que a que
// veio com o app: baixa, confere a assinatura do pacote (integrity sha512 do npm),
// extrai só o claude.exe para <dados>/engines/claude/<versão>, testa (versão + lista
// de modelos) e só então passa a usar. Qualquer falha deixa tudo como estava.
//
// O Codex não precisa disso: ele busca a lista de modelos na internet a cada vez.
import { app } from 'electron'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'

import { powerKey } from '../../shared/integrity'
import { closeAll, isOff, openAll, type Power } from '../integrity/seal'

const PLATFORM_PKG = `claude-agent-sdk-${process.platform}-${process.arch}`
const EXE = process.platform === 'win32' ? 'claude.exe' : 'claude'
const REGISTRY = `https://registry.npmjs.org/@anthropic-ai/${PLATFORM_PKG}/latest`

interface Installed {
  version: string
  path: string
}

function enginesDir(): string {
  return join(app.getPath('userData'), 'engines', 'claude')
}

function stateFile(): string {
  return join(app.getPath('userData'), 'engines', 'claude.json')
}

/** O Claude Code que veio com o app (pacote da plataforma, ao lado do SDK). */
function bundled(): Installed {
  const sdkDir = dirname(createRequire(__filename).resolve('@anthropic-ai/claude-agent-sdk'))
  const candidates = [
    join(dirname(sdkDir), PLATFORM_PKG),
    join(sdkDir, 'node_modules', '@anthropic-ai', PLATFORM_PKG)
  ]
  const dir = candidates.find((path) => existsSync(join(path, EXE)))
  if (!dir) throw new Error('Não encontrei o Claude Code que vem com o app.')
  let version = '0.0.0'
  try {
    version = (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version: string })
      .version
  } catch {
    // Sem versão conhecida: qualquer atualização vale.
  }
  return { version, path: join(dir, EXE) }
}

const KEY = powerKey.one('engine', 'claude')
const powersOf = (value: Installed): Power[] => [
  { key: KEY, kind: 'engine', value: value.path, projectId: null, name: 'Claude' }
]

let updated: Installed | null = null
let loaded = false

/** Lê uma vez do disco o que foi atualizado. */
function readState(): Installed | null {
  if (!loaded) {
    loaded = true
    try {
      const read = JSON.parse(readFileSync(stateFile(), 'utf8')) as Installed
      const [saved] = openAll([read], powersOf)
      if (saved.path && existsSync(saved.path)) updated = saved
    } catch {
      // Ainda não houve atualização.
    }
  }
  return updated
}

/** O atualizado, se existir e for mais novo que o do app. */
function current(): Installed | null {
  readState()
  return updated && newer(updated.version, bundled().version) ? updated : null
}

/** Caminho do Claude Code a usar: o atualizado, ou o que veio com o app. */
export function claudeExecutable(): string {
  readState()
  if (isOff(KEY)) {
    throw new Error(
      'O programa do Claude neste computador mudou de lugar. Os agentes do Claude ficam parados até o dono conferir, na faixa do topo.'
    )
  }
  return current()?.path ?? bundled().path
}

export function powerOf(): Power | undefined {
  const found = readState()
  return found ? powersOf(found)[0] : undefined
}

export async function reseal(): Promise<void> {
  const found = readState()
  if (found) await writeState(found)
}

async function writeState(value: Installed): Promise<void> {
  const { items, done } = closeAll([value], powersOf)
  await mkdir(dirname(stateFile()), { recursive: true })
  await writeFile(`${stateFile()}.tmp`, JSON.stringify(items[0], null, 2), 'utf8')
  await rename(`${stateFile()}.tmp`, stateFile())
  done()
}

/** Versão em uso (para a tela e os registros). */
export function claudeVersion(): string {
  return current()?.version ?? bundled().version
}

/** "0.3.356" > "0.3.331"? (Só números; o npm do SDK não usa sufixos.) */
function newer(a: string, b: string): boolean {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0)
  }
  return false
}

/**
 * Lê o .tgz do npm e grava só o arquivo `wanted` (ex.: "package/claude.exe"). O formato
 * tar é simples (cabeçalhos de 512 bytes), então não precisa de biblioteca.
 */
function extractOne(wanted: string, target: string): Writable {
  let buffer = Buffer.alloc(0)
  let remaining = 0
  let padding = 0
  let out: ReturnType<typeof createWriteStream> | null = null
  let found = false
  let done = false
  let longName: string | null = null

  const writeOut = (chunk: Buffer): Promise<void> =>
    new Promise((resolve, reject) => {
      if (!out) return resolve()
      out.write(chunk, (err) => (err ? reject(err) : resolve()))
    })

  return new Writable({
    async write(chunk: Buffer, _enc, callback) {
      try {
        buffer = Buffer.concat([buffer, chunk])
        while (!done) {
          if (remaining > 0) {
            if (buffer.length === 0) break
            const take = Math.min(remaining, buffer.length)
            await writeOut(buffer.subarray(0, take))
            buffer = buffer.subarray(take)
            remaining -= take
            if (remaining === 0 && out) {
              await new Promise<void>((resolve) => out?.end(resolve))
              out = null
              found = true
            }
            continue
          }
          if (padding > 0) {
            if (buffer.length < padding) break
            buffer = buffer.subarray(padding)
            padding = 0
            continue
          }
          if (buffer.length < 512) break
          const header = buffer.subarray(0, 512)
          buffer = buffer.subarray(512)
          if (header.every((b) => b === 0)) {
            done = true
            break
          }
          const field = (start: number, length: number): string =>
            header
              .subarray(start, start + length)
              .toString('utf8')
              .replace(/\0.*$/s, '')
          const size = parseInt(field(124, 12).trim() || '0', 8)
          const type = field(156, 1)
          const prefix = field(345, 155)
          const pad = (512 - (size % 512)) % 512
          if (type === 'L' || type === 'x') {
            // Nome longo (GNU) ou cabeçalho estendido (pax): lê o conteúdo e segue. Se
            // ainda não chegou inteiro, devolve o cabeçalho e espera o próximo pedaço.
            if (buffer.length < size) {
              buffer = Buffer.concat([header, buffer])
              break
            }
            const data = buffer.subarray(0, size).toString('utf8')
            buffer = buffer.subarray(size)
            padding = pad
            if (type === 'L') longName = data.replace(/\0.*$/s, '')
            else longName = /(?:^|\n)\d+ path=([^\n]+)/.exec(data)?.[1] ?? null
            continue
          }
          const name = longName ?? (prefix ? `${prefix}/${field(0, 100)}` : field(0, 100))
          longName = null
          padding = pad
          remaining = size
          if (name === wanted && (type === '0' || type === '' || type === '\0')) {
            out = createWriteStream(target)
            if (size === 0) {
              await new Promise<void>((resolve) => out?.end(resolve))
              out = null
              found = true
            }
          } else {
            out = null
          }
          // (Arquivos que não interessam passam pelo mesmo caminho, sem gravar nada.)
        }
        callback()
      } catch (err) {
        callback(err as Error)
      }
    },
    final(callback) {
      callback(found ? null : new Error(`O pacote não tem ${wanted}.`))
    }
  })
}

const run = (file: string, args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 60_000, windowsHide: true }, (err, stdout) =>
      err ? reject(err) : resolve(String(stdout))
    )
  })

let checking: Promise<boolean> | null = null

/**
 * Confere se há um Claude Code mais novo e, se houver, instala. Devolve true quando
 * trocou de versão. `test` recebe o executável novo e precisa passar (ex.: listar os
 * modelos) para ele valer.
 */
export function updateClaude(test: (exe: string) => Promise<void>): Promise<boolean> {
  checking ??= check(test).finally(() => {
    checking = null
  })
  return checking
}

async function check(test: (exe: string) => Promise<void>): Promise<boolean> {
  const response = await fetch(REGISTRY, { signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`npm respondeu ${response.status}`)
  const latest = (await response.json()) as {
    version: string
    dist: { tarball: string; integrity?: string }
  }
  const inUse = claudeVersion()
  if (!newer(latest.version, inUse)) {
    await cleanup()
    return false
  }

  const dir = join(enginesDir(), latest.version)
  const temp = `${dir}.baixando`
  await rm(temp, { recursive: true, force: true })
  await mkdir(temp, { recursive: true })
  try {
    const download = await fetch(latest.dist.tarball, { signal: AbortSignal.timeout(15 * 60_000) })
    if (!download.ok || !download.body) throw new Error(`download respondeu ${download.status}`)
    // Confere a assinatura do pacote enquanto baixa e extrai.
    const [algorithm, expected] = (latest.dist.integrity ?? '').split('-', 2)
    const hash = algorithm ? createHash(algorithm) : null
    const source = Readable.fromWeb(download.body as Parameters<typeof Readable.fromWeb>[0])
    source.on('data', (chunk: Buffer) => hash?.update(chunk))
    await pipeline(source, createGunzip(), extractOne(`package/${EXE}`, join(temp, EXE)))
    if (hash && hash.digest('base64') !== expected) {
      throw new Error('O pacote baixado não confere com o do npm.')
    }
    // Testa antes de usar: tem que abrir (responder a versão) e listar os modelos. (O
    // Claude Code se apresenta como 2.1.x; o pacote do npm é 0.3.x.)
    const version = await run(join(temp, EXE), ['--version'])
    if (!/\d+\.\d+\.\d+/.test(version)) throw new Error(`não abriu: ${version.trim()}`)
    await test(join(temp, EXE))
    await rm(dir, { recursive: true, force: true })
    await rename(temp, dir)
  } catch (err) {
    await rm(temp, { recursive: true, force: true }).catch(() => undefined)
    throw err
  }

  updated = { version: latest.version, path: join(dir, EXE) }
  await writeState(updated)
  console.log(`Claude Code atualizado para ${latest.version}.`)
  return true
}

/** Apaga versões antigas (as em uso pelo Windows ficam para a próxima vez). */
async function cleanup(): Promise<void> {
  const keep = current()?.path
  const entries = await readdir(enginesDir()).catch(() => [] as string[])
  for (const name of entries) {
    const path = join(enginesDir(), name)
    if (keep && keep.startsWith(path)) continue
    await rm(path, { recursive: true, force: true }).catch(() => undefined)
  }
}
