// Cópia da pasta de dados, feita antes de instalar uma versão nova: se a nova estragar algo,
// dá para voltar à anterior com tudo como estava (o passo a passo está em
// .claude/skills/the-tree-developer/references/testes.md).
//
// Fica em <dados>/copias, uma pasta por cópia, as 2 últimas. Nunca sai do computador. As
// chaves vão como estão, criptografadas pelo Windows para esta conta.
//
// Só pode rodar com o app já parado e tudo gravado: o Windows não deixa trocar um arquivo que
// está sendo copiado, e a conversa que tentasse gravar naquele instante perderia a gravação.
import { app } from 'electron'
import type { BackupFailure, DataBackup } from '../shared/types'
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const KEEP = 2
const NAME = /^versao-[\w.-]+_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/
const UNFINISHED = '.incompleta'

/**
 * O que não entra. O resto entra, para um arquivo de dados novo não ficar de fora por
 * esquecimento.
 */
const LEFT_OUT = new Set(
  [
    'copias',
    'copia-falhou.json',
    // As contas abertas no navegador: não se duplicam.
    'browser-profile',
    'browser-temp',
    // Programas baixados de novo quando faltam.
    'engines',
    // Pasta de trabalho dos agentes nos chats rápidos: o app não a lê nem muda ao atualizar, e
    // pode ter centenas de MB. As conversas deles estão em `chats`.
    'quick-chats',
    // Do Chromium: cache e estado da janela, refeitos ao abrir.
    'Cache',
    'Code Cache',
    'DawnCache',
    'DawnGraphiteCache',
    'DawnWebGPUCache',
    'GPUCache',
    'GPUPersistentCache',
    'GrShaderCache',
    'ShaderCache',
    'Shared Dictionary',
    'Service Worker',
    'Session Storage',
    'Extension State',
    'blob_storage',
    'Network',
    'Crashpad',
    'DIPS',
    'DIPS-wal',
    'DIPS-shm',
    'declarative_performance_observer.db',
    'declarative_performance_observer.db-journal',
    'lockfile',
    'DevToolsActivePort'
  ].map((name) => name.toLowerCase())
)

/** Preferências da tela, com o Chromium ainda de posse dos arquivos: entra o que der. */
const BEST_EFFORT = new Set(['local storage'])

export const backupsDir = (): string => join(app.getPath('userData'), 'copias')

/** As cópias prontas, da mais nova para a mais antiga. */
export async function listBackups(): Promise<string[]> {
  const names = await readdir(backupsDir()).catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return []
    throw err
  })
  const when = (name: string): string => name.slice(name.indexOf('_'))
  return names.filter((n) => NAME.test(n)).sort((a, b) => when(b).localeCompare(when(a)))
}

/** As cópias, com a versão que as fez e a hora (que estão no nome da pasta). */
export async function backupsMade(): Promise<DataBackup[]> {
  return (await listBackups()).map((name) => {
    const [, version, day, time] = name.match(/^versao-(.+)_([\d-]{10})_([\d-]{8})$/) ?? []
    return { version, at: new Date(`${day}T${time.replaceAll('-', ':')}`).getTime() }
  })
}

// ---- Quando a cópia falha -----------------------------------------------------------

/** Falhou ao fechar o app: fica escrito, para a faixa dizer ao abrir de novo. */
const failureFile = (): string => join(app.getPath('userData'), 'copia-falhou.json')

const GB = 1024 ** 3

async function sizeOf(path: string): Promise<number> {
  const entries = await readdir(path, { withFileTypes: true }).catch(() => [])
  const sizes = entries.map((entry) => {
    const inner = join(path, entry.name)
    if (entry.isDirectory()) return sizeOf(inner)
    return entry.isFile() ? stat(inner).then((s) => s.size, () => 0) : 0
  })
  return (await Promise.all(sizes)).reduce((sum, size) => sum + size, 0)
}

/** Por que falhou, e quanto falta de espaço (com folga, para não faltar de novo). */
export async function whyFailed(err: unknown): Promise<BackupFailure> {
  if ((err as NodeJS.ErrnoException | null)?.code !== 'ENOSPC') return { space: false, missingGb: null }
  try {
    const root = app.getPath('userData')
    const disk = await statfs(root)
    const names = (await readdir(root)).filter((name) => !LEFT_OUT.has(name.toLowerCase()))
    const sizes = await Promise.all(
      names.map(async (name) => (await sizeOf(join(root, name))) || (await stat(join(root, name))).size)
    )
    const missing = sizes.reduce((sum, size) => sum + size, 0) - disk.bavail * disk.bsize
    return { space: true, missingGb: Math.max(1, Math.ceil(missing / GB + 0.5)) }
  } catch {
    return { space: true, missingGb: null }
  }
}

export async function rememberFailure(failure: BackupFailure): Promise<void> {
  // Com o disco cheio pode não caber nem isto: aí a faixa aparece como sempre.
  await writeFile(failureFile(), JSON.stringify(failure)).catch(() => undefined)
}

/** Lê e esquece: vale para esta abertura do app. */
export async function takeFailure(): Promise<BackupFailure | null> {
  try {
    const raw = JSON.parse(await readFile(failureFile(), 'utf8')) as Partial<BackupFailure>
    const gb = raw.missingGb
    return { space: raw.space === true, missingGb: typeof gb === 'number' && gb > 0 ? gb : null }
  } catch {
    return null
  } finally {
    await rm(failureFile(), { force: true }).catch(() => undefined)
  }
}

/** Copia a pasta. Atalhos não são seguidos: poderiam levar a qualquer lugar do disco. */
async function copyDir(from: string, to: string, tolerant: boolean): Promise<void> {
  await mkdir(to, { recursive: true })
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = join(from, entry.name)
    if (entry.isDirectory()) await copyDir(source, join(to, entry.name), tolerant)
    else if (entry.isFile() && !entry.name.endsWith('.tmp')) {
      const copy = copyFile(source, join(to, entry.name))
      await (tolerant ? copy.catch(() => undefined) : copy)
    }
  }
}

function stamp(now: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0')
  const day = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join('-')
  return `${day}_${[now.getHours(), now.getMinutes(), now.getSeconds()].map(two).join('-')}`
}

/** Guarda uma cópia dos dados e tira as antigas. Falhou = nada muda nas que já existem. */
export async function backupData(now = new Date()): Promise<string> {
  const root = app.getPath('userData')
  const dir = backupsDir()
  const target = join(dir, `versao-${app.getVersion()}_${stamp(now)}`)
  await mkdir(dir, { recursive: true })
  // Sobras de uma cópia interrompida (computador desligado no meio).
  for (const name of await readdir(dir)) {
    if (name.startsWith('versao-') && name.endsWith(UNFINISHED)) {
      await rm(join(dir, name), { recursive: true, force: true })
    }
  }
  const working = target + UNFINISHED
  try {
    await mkdir(working)
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const name = entry.name.toLowerCase()
      if (LEFT_OUT.has(name) || name.endsWith('.tmp')) continue
      if (entry.isDirectory()) {
        await copyDir(join(root, entry.name), join(working, entry.name), BEST_EFFORT.has(name))
      } else if (entry.isFile()) {
        await copyFile(join(root, entry.name), join(working, entry.name))
      }
    }
    // Só com o nome definitivo ela vale como cópia.
    await rename(working, target)
  } catch (err) {
    await rm(working, { recursive: true, force: true }).catch(() => undefined)
    throw err
  }
  // Não conseguir tirar uma antiga não invalida a nova.
  for (const old of (await listBackups()).slice(KEEP)) {
    await rm(join(dir, old), { recursive: true, force: true }).catch((err) =>
      console.error('Falha ao tirar uma cópia antiga dos dados:', err)
    )
  }
  return target
}
