// Anexos que ninguém mais usa: a conversa foi excluída, ou o anexo foi tirado da caixa
// antes do envio. A cópia ficava em <dados do app>/attachments para sempre.
//
// Apagar é sem volta, então na dúvida fica: só sai a pasta que o próprio app criou (o nome
// é um código), parada há uma semana, e que nenhum arquivo do app cita, em duas leituras
// separadas. Se algum arquivo não puder ser lido, nada é apagado.
import { app } from 'electron'
import { readFile, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { attachmentsDir } from './store'

const WEEK_MS = 7 * 24 * 60 * 60 * 1000
/** Folga da abertura do app, e entre as duas leituras: ao enviar, o anexo passa do
 *  rascunho para a conversa, e por um instante não está em nenhum dos dois arquivos. */
const START_MS = 60_000
const RECHECK_MS = 10_000

const SLOT = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const SLOTS = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi

/** Onde o app guarda texto seu (o resto da pasta de dados é do navegador interno). */
const FOLDERS = ['chats', 'drafts', 'boards', 'automation-runs', 'project-settings']

async function entries(dir: string) {
  try {
    return await readdir(dir, { withFileTypes: true })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
}

async function filesIn(dir: string, deep: boolean): Promise<string[]> {
  const found: string[] = []
  for (const entry of await entries(dir)) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (deep) found.push(...(await filesIn(path, true)))
    } else if (/\.json(\.tmp)?$/.test(entry.name)) found.push(path)
  }
  return found
}

/**
 * Todo código citado em qualquer arquivo do app. Lê o texto cru, e não os campos: um lugar
 * novo que passe a guardar anexo já fica protegido sem ninguém lembrar desta limpeza.
 */
async function cited(): Promise<Set<string>> {
  const root = app.getPath('userData')
  const files = await filesIn(root, false)
  for (const folder of FOLDERS) files.push(...(await filesIn(join(root, folder), true)))
  const ids = new Set<string>()
  for (const file of files) {
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (err) {
      // Sumiu entre listar e ler (arquivo temporário): não cita nada. Outro erro sobe.
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw err
    }
    for (const [id] of text.matchAll(SLOTS)) ids.add(id.toLowerCase())
  }
  return ids
}

/** Apaga os anexos sem uso e devolve quantos foram. */
export async function removeUnusedAttachments(recheckMs = RECHECK_MS): Promise<number> {
  const old: string[] = []
  for (const entry of await entries(attachmentsDir())) {
    if (!entry.isDirectory() || !SLOT.test(entry.name)) continue
    const { mtimeMs } = await stat(join(attachmentsDir(), entry.name))
    if (Date.now() - mtimeMs > WEEK_MS) old.push(entry.name)
  }
  if (old.length === 0) return 0
  const first = await cited()
  let unused = old.filter((id) => !first.has(id))
  if (unused.length === 0) return 0
  await new Promise((resolve) => setTimeout(resolve, recheckMs))
  const second = await cited()
  unused = unused.filter((id) => !second.has(id))
  for (const id of unused) await rm(join(attachmentsDir(), id), { recursive: true, force: true })
  return unused.length
}

/** Uma vez por abertura do app, depois que ele já está de pé. */
export function startAttachmentCleanup(): void {
  setTimeout(() => {
    removeUnusedAttachments().catch((err) => console.error('Falha ao limpar anexos:', err))
  }, START_MS).unref()
}
