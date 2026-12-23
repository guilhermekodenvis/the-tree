// O que você escreveu e ainda não enviou, por conversa (projetos e chats rápidos):
// texto da caixa, skills escolhidas, anexos já copiados e cartões de pergunta preenchidos
// pela metade. Um arquivo por projeto em <dados do app>/drafts.
//
// Fica fora do arquivo da conversa de propósito: aquele leva o histórico inteiro e seria
// regravado a cada pausa na digitação. E fica no processo principal, não na tela: a tela
// manda cada mudança para cá na hora e só a gravação espera meio segundo, então sair do
// app grava o que está na memória, sem depender de a janela ainda responder.
import { app } from 'electron'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ChatDraft, QuestionPartial } from '../../shared/types'

/** Pausa na digitação antes de gravar. */
const SAVE_DELAY_MS = 500

/** Rascunho da caixa e, por id, as perguntas ainda sem resposta. */
type Stored = ChatDraft & { questions?: Record<string, QuestionPartial> }
type Drafts = Record<string, Stored>

const EMPTY: Stored = { text: '', skills: [], attachments: [] }

interface Waiter {
  resolve(): void
  reject(err: unknown): void
}

interface ProjectDrafts {
  drafts: Drafts
  timer: NodeJS.Timeout | null
  /** Quem espera a próxima gravação, para saber se deu certo. */
  waiters: Waiter[]
  /** Uma gravação por vez: duas ao mesmo tempo usariam o mesmo arquivo temporário. */
  writing: Promise<void>
}

const cache = new Map<string, Promise<ProjectDrafts>>()
/** Os já lidos, para quem não pode esperar (evento de agente no meio da sessão). */
const ready = new Map<string, ProjectDrafts>()

function fileOf(projectId: string): string {
  // O id é um UUID gerado pelo app; a checagem impede um caminho estranho de escapar da pasta.
  if (!/^[\w-]+$/.test(projectId)) throw new Error(`Id de projeto inválido: ${projectId}`)
  return join(app.getPath('userData'), 'drafts', `${projectId}.json`)
}

async function read(projectId: string): Promise<ProjectDrafts> {
  let drafts: Drafts = {}
  try {
    const parsed = JSON.parse(await readFile(fileOf(projectId), 'utf8')) as unknown
    if (parsed && typeof parsed === 'object') drafts = parsed as Drafts
  } catch (err) {
    // Sem arquivo = nada guardado. Outro erro sobe, para não gravar por cima de um
    // arquivo que não conseguimos ler.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
  }
  return { drafts, timer: null, waiters: [], writing: Promise.resolve() }
}

function load(projectId: string): Promise<ProjectDrafts> {
  let found = cache.get(projectId)
  if (!found) {
    found = read(projectId)
    cache.set(projectId, found)
    // Leitura que falhou não fica na memória: a próxima tenta de novo.
    found.then(
      (project) => ready.set(projectId, project),
      () => cache.delete(projectId)
    )
  }
  return found
}

function write(projectId: string, project: ProjectDrafts): Promise<void> {
  if (project.timer) clearTimeout(project.timer)
  project.timer = null
  const waiters = project.waiters
  project.waiters = []
  const run = project.writing.then(async () => {
    const file = fileOf(projectId)
    await mkdir(join(file, '..'), { recursive: true })
    const temp = `${file}.tmp`
    await writeFile(temp, JSON.stringify(project.drafts), 'utf8')
    await rename(temp, file)
  })
  project.writing = run.catch((err) => console.error('Falha ao guardar rascunhos:', err))
  run.then(
    () => waiters.forEach((w) => w.resolve()),
    (err) => waiters.forEach((w) => w.reject(err))
  )
  return project.writing
}

/** Muda na memória já e agenda a gravação. A promessa termina quando chega ao disco. */
function change(
  projectId: string,
  project: ProjectDrafts,
  conversationId: string,
  draft: Stored,
  now: boolean
): Promise<void> {
  const questions = Object.keys(draft.questions ?? {}).length
  if (draft.text || draft.skills.length || draft.attachments.length || questions) {
    project.drafts[conversationId] = draft
  } else {
    delete project.drafts[conversationId]
  }
  const saved = new Promise<void>((resolve, reject) => project.waiters.push({ resolve, reject }))
  if (project.timer) clearTimeout(project.timer)
  if (now) void write(projectId, project)
  else project.timer = setTimeout(() => void write(projectId, project), SAVE_DELAY_MS)
  return saved
}

export async function get(projectId: string, conversationId: string): Promise<ChatDraft | null> {
  return (await load(projectId)).drafts[conversationId] ?? null
}

/** Guarda o rascunho (vazio = apaga). `now`: grava já, sem esperar a pausa na digitação. */
export async function save(
  projectId: string,
  conversationId: string,
  draft: ChatDraft,
  now: boolean
): Promise<void> {
  const project = await load(projectId)
  const { questions } = project.drafts[conversationId] ?? EMPTY
  await change(projectId, project, conversationId, { ...draft, questions }, now)
}

/** Preenchimento de uma pergunta (null = respondida ou fechada: não guarda mais). */
export async function saveQuestion(
  projectId: string,
  conversationId: string,
  requestId: string,
  partial: QuestionPartial | null
): Promise<void> {
  const project = await load(projectId)
  const current = project.drafts[conversationId] ?? EMPTY
  if (!partial && !current.questions?.[requestId]) return
  const { [requestId]: _old, ...rest } = current.questions ?? {}
  const questions = partial ? { ...rest, [requestId]: partial } : rest
  await change(projectId, project, conversationId, { ...current, questions }, !partial)
}

/** Preenchimento de uma pergunta, sem esperar o disco (só o que já está na memória). */
export function questionNow(
  projectId: string,
  conversationId: string,
  requestId: string
): QuestionPartial | undefined {
  return ready.get(projectId)?.drafts[conversationId]?.questions?.[requestId]
}

/** Perguntas preenchidas pela metade, por conversa. */
export async function questions(
  projectId: string
): Promise<Record<string, Record<string, QuestionPartial>>> {
  const { drafts } = await load(projectId)
  return Object.fromEntries(Object.entries(drafts).map(([id, d]) => [id, d.questions ?? {}]))
}

/** Conversa excluída: o que não foi enviado nela vai junto. */
export async function remove(projectId: string, conversationId: string): Promise<void> {
  const project = await load(projectId)
  if (project.drafts[conversationId]) await change(projectId, project, conversationId, EMPTY, true)
}

/** Projeto removido: apaga o arquivo inteiro. */
export async function removeProject(projectId: string): Promise<void> {
  const project = await cache.get(projectId)?.catch(() => null)
  cache.delete(projectId)
  ready.delete(projectId)
  if (project) {
    if (project.timer) clearTimeout(project.timer)
    await project.writing
  }
  await rm(fileOf(projectId), { force: true })
}

/** Grava já o que estiver esperando (ao sair da conversa e ao fechar o app). */
export async function flush(projectId?: string): Promise<void> {
  const ids = projectId === undefined ? [...cache.keys()] : [projectId]
  await Promise.all(
    ids.map(async (id) => {
      const project = await cache.get(id)?.catch(() => null)
      if (project) await (project.timer ? write(id, project) : project.writing)
    })
  )
}
