// Skills do usuário, guardadas em skills.json na pasta de dados do app.
//
// Uma skill é uma pasta com SKILL.md (o formato do Claude Code) ou um arquivo .md
// solto. O app só guarda onde ela está: o conteúdo é lido do disco na hora de usar,
// então editar o arquivo vale na próxima mensagem. Remover uma skill do app nunca
// apaga nada do disco.
//
// Skill global (projectId null) pode ser usada em qualquer projeto e "importada"
// para a aba Skills de um projeto. Skill local pertence a um projeto só e nunca
// aparece nos outros.
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { SKILL_MAX, type ProjectSkills, type Skill, type SkillDraft } from '../../shared/types'
import { isInside, realLocalPath, refuseNetwork } from '../files/paths'
import { powerKey } from '../../shared/integrity'
import { closeAll, decided, forget, isFirst, isLost, isOff, offOf, openAll, quietOf, type Power } from '../integrity/seal'
import * as projects from '../projects/store'

interface StoredSkill {
  id: string
  path: string
  projectId: string | null
  /** Um agente escreveu o arquivo (skill_create): o cartão avisa o dono. */
  byAgent?: true
  /**
   * Um agente a pôs no projeto (S25): vale só enquanto o arquivo de verdade continuar dentro
   * da pasta do projeto ('project') ou for exatamente este, que o dono permitiu num cartão.
   */
  limit?: 'project' | { file: string }
}

/** Skill achada num caminho pedido por um agente, com o arquivo de verdade por trás dela. */
export interface FoundSkill {
  path: string
  file: string
  inside: boolean
}

interface SkillsData {
  skills: StoredSkill[]
  /** Skills globais importadas por projeto, na ordem em que foram importadas. */
  imports: Record<string, string[]>
}

/** Conteúdo pronto para mandar ao agente. */
export interface SkillContent {
  name: string
  /** Arquivo com as instruções (SKILL.md ou o .md solto). */
  file: string
  /** Pasta onde ficam os arquivos auxiliares da skill. */
  dir: string
  body: string
}

const SKILL_FILE = 'SKILL.md'

let cache: SkillsData | null = null

function storeFile(): string {
  return join(app.getPath('userData'), 'skills.json')
}

const powersOf =
  (outside: Set<string>) =>
  (s: StoredSkill): Power[] => [
    {
      key: powerKey.one('skill', s.id),
      kind: 'skill',
      value: s,
      projectId: s.projectId,
      name: fallbackName(s.path),
      // Achado M1: até a 0.1.7, um agente adicionava skill de qualquer pasta. O app não sabe quem a
      // adicionou, então o dono confirma as de projeto cujo arquivo fica fora dele.
      ask: outside.has(s.id)
    }
  ]

async function outsideProject(list: StoredSkill[]): Promise<Set<string>> {
  const out = new Set<string>()
  if (!isFirst() && !isLost()) return out
  for (const s of list) {
    // Na primeira abertura, `limit` diz que um cartão já tratou dela; sem o registro, não prova nada.
    if (s.projectId === null || (s.limit && !isLost())) continue
    const home = (await projects.get(s.projectId).catch(() => undefined))?.path
    const inside = await (async () => {
      if (!home) return false
      const real = await realLocalPath(instructionsOf(s.path), home)
      return isInside(await realLocalPath(home, home), real)
    })().catch(() => false)
    if (!inside) out.add(s.id)
  }
  return out
}

/** Desligada até o dono conferir (S21). */
export const isHeld = (id: string): boolean => isOff(powerKey.one('skill', id))

export async function powerOf(id: string): Promise<Power | undefined> {
  const found = (await load()).skills.find((s) => s.id === id)
  return found && powersOf(new Set())(found)[0]
}

/** Para o dono conferir: onde está o arquivo de verdade, e se ele ainda existe. */
export async function fileFor(id: string): Promise<{ file: string; missing: boolean; byAgent: boolean }> {
  const found = (await load()).skills.find((s) => s.id === id)
  if (!found) return { file: '', missing: true, byAgent: false }
  const asked = instructionsOf(found.path)
  const file = await realpath(asked).catch(() => null)
  return { file: file ?? asked, missing: file === null, byAgent: found.byAgent === true }
}

/** Grava como está. `confirmed`: a de fora do projeto passa a valer só para o arquivo de agora. */
export async function reseal(confirmed?: string): Promise<void> {
  const data = await load()
  const at = data.skills.find((s) => s.id === confirmed)
  if (at?.projectId && at.limit !== 'project') {
    const { file, missing } = await fileFor(at.id)
    if (missing) throw new Error('O arquivo não existe mais.')
    at.limit = { file }
  }
  await save(data)
}

async function load(): Promise<SkillsData> {
  if (cache) return cache
  try {
    const parsed = JSON.parse(await readFile(storeFile(), 'utf8')) as Partial<SkillsData>
    const list = Array.isArray(parsed.skills) ? parsed.skills : []
    const outside = await outsideProject(list)
    // Outra leitura pode ter terminado enquanto esta conferia as pastas.
    if (cache) return cache
    cache = {
      skills: openAll(list, powersOf(outside)),
      imports: parsed.imports && typeof parsed.imports === 'object' ? parsed.imports : {}
    }
  } catch (err) {
    // Arquivo ainda não existe na primeira vez. Outro erro sobe, para não
    // sobrescrever uma lista que não conseguimos ler.
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    cache = { skills: [], imports: {} }
  }
  return cache
}

async function save(data: SkillsData): Promise<void> {
  const file = storeFile()
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.tmp`
  const { items: skills, done } = closeAll(data.skills, powersOf(new Set()))
  await writeFile(temp, JSON.stringify({ ...data, skills }, null, 2), 'utf8')
  await rename(temp, file)
  cache = data
  done()
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** Arquivo de instruções: SKILL.md dentro da pasta, ou o próprio arquivo. */
function instructionsOf(path: string): string {
  return /\.(md|markdown|txt)$/i.test(path) ? path : join(path, SKILL_FILE)
}

/**
 * Texto da skill. A que um agente adicionou é conferida de novo a cada leitura, porque o
 * atalho pode ter sido trocado depois; e o que se lê é o arquivo conferido, não o atalho.
 */
async function readInstructions(stored: StoredSkill): Promise<string> {
  return readFile(await allowedFile(stored), 'utf8')
}

/** O arquivo de verdade por trás da skill, se ela ainda puder usá-lo. */
async function allowedFile(stored: StoredSkill): Promise<string> {
  const file = instructionsOf(stored.path)
  if (!stored.limit) return file
  const home = stored.projectId ? (await projects.get(stored.projectId))?.path : undefined
  const real = await realLocalPath(file, home)
  const allowed =
    stored.limit === 'project'
      ? home !== undefined && isInside(await realLocalPath(home, home), real)
      : samePath(stored.limit.file, real)
  if (!allowed) throw new SkillMoved()
  return real
}

class SkillMoved extends Error {}

/** Nome de pasta a partir do nome da skill ("Revisar PR" → "revisar-pr"). Nunca é um caminho. */
export function slug(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 60)
      .replace(/^-|-$/g, '') || 'skill'
  )
}

/** Uma linha só, sem aspas soltas, para o cabeçalho do SKILL.md. */
const yamlLine = (text: string): string => JSON.stringify(text.replace(/\s+/g, ' ').trim())

/** Uma skill aberta no estúdio: o arquivo como estava, e as partes que o dono edita. */
export interface OpenedSkill {
  file: string
  whole: string
  draft: SkillDraft
  projectId: string | null
  /** Outros arquivos na pasta da skill, que o estúdio não muda. */
  others: number
}

/**
 * O arquivo inteiro de uma skill. De uma que já existe, o que mais houver no cabeçalho fica como
 * está, e o que não mudou não é reescrito: o antes e depois mostra só o que é novo.
 */
export function compose(draft: SkillDraft, was?: Pick<OpenedSkill, 'whole' | 'draft'>): string {
  if (!was) {
    const head = [`name: ${yamlLine(draft.name)}`, `description: ${yamlLine(draft.description)}`]
    return `---\n${head.join('\n')}\n---\n\n${draft.text.trim()}\n`
  }
  const eol = was.whole.includes('\r\n') ? '\r\n' : '\n'
  const { body } = parseFrontmatter(was.whole)
  const head = was.whole.slice(0, was.whole.length - body.length)
  const fields = head.trimEnd().split(/\r?\n/).slice(1, -1)
  let touched = false
  for (const key of ['description', 'name'] as const) {
    if (draft[key].trim() === was.draft[key].trim()) continue
    touched = true
    const line = `${key}: ${yamlLine(draft[key])}`
    const at = fields.findIndex((field) => field.startsWith(`${key}:`))
    if (at < 0) {
      fields.unshift(line)
      continue
    }
    // Valor em várias linhas recuadas: sai junto.
    let size = 1
    while (/^\s+\S/.test(fields[at + size] ?? '')) size++
    fields.splice(at, size, line)
  }
  const newHead = touched ? ['---', ...fields, '---', ...(head ? [''] : ['', ''])].join(eol) : head
  const text = draft.text.trim()
  if (text === was.draft.text.trim()) return newHead + body
  const gap = /^\s*/.exec(body)?.[0] ?? ''
  const end = body.trim() ? (/\s*$/.exec(body)?.[0] ?? '') : eol
  return newHead + (body.trim() ? gap : head ? eol : '') + text.replace(/\n/g, eol) + end
}

/** Lê o cabeçalho `---` do Markdown (name, description). Aceita valores em várias linhas. */
function parseFrontmatter(text: string): { meta: Record<string, string>; body: string } {
  const match = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!match) return { meta: {}, body: text }
  const meta: Record<string, string> = {}
  const lines = match[1].split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const field = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[i])
    if (!field) continue
    let value = field[2].trim()
    // "description: >" ou "|": o texto vem nas linhas recuadas seguintes.
    if (value === '' || /^[>|][+-]?$/.test(value)) {
      const parts: string[] = []
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) parts.push(lines[++i].trim())
      value = parts.join(' ')
    }
    meta[field[1]] = value.replace(/^(['"])(.*)\1$/, '$2')
  }
  return { meta, body: text.slice(match[0].length) }
}

/** Nome sem extensão de um arquivo solto; nome da pasta para SKILL.md. */
function fallbackName(path: string): string {
  const file = instructionsOf(path)
  return file === path ? basename(path, extname(path)) : basename(path)
}

async function describe(stored: StoredSkill): Promise<Skill> {
  const base = {
    id: stored.id,
    path: stored.path,
    projectId: stored.projectId,
    ...(stored.byAgent ? { byAgent: true } : {}),
    ...(isHeld(stored.id) ? { held: true } : {})
  }
  try {
    const { meta } = parseFrontmatter(await readInstructions(stored))
    return {
      ...base,
      name: meta.name || fallbackName(stored.path),
      description: meta.description ?? '',
      missing: false
    }
  } catch {
    return { ...base, name: fallbackName(stored.path), description: '', missing: true }
  }
}

const byName = (a: Skill, b: Skill): number => a.name.localeCompare(b.name, 'pt-BR')

export async function listGlobal(): Promise<Skill[]> {
  const data = await load()
  const skills = await Promise.all(data.skills.filter((s) => s.projectId === null).map(describe))
  return skills.sort(byName)
}

export async function listProject(projectId: string): Promise<ProjectSkills> {
  const data = await load()
  const own = await Promise.all(data.skills.filter((s) => s.projectId === projectId).map(describe))
  const globals = new Map(data.skills.filter((s) => s.projectId === null).map((s) => [s.id, s]))
  const imported = await Promise.all(
    (data.imports[projectId] ?? []).flatMap((id) => {
      const stored = globals.get(id)
      return stored ? [describe(stored)] : []
    })
  )
  return { own: own.sort(byName), imported: imported.sort(byName) }
}

/**
 * Skills que uma conversa do projeto pode usar: as do projeto, as globais
 * importadas e depois as demais globais. Nunca as locais de outro projeto.
 */
export async function available(projectId: string): Promise<Skill[]> {
  const { own, imported } = await listProject(projectId)
  const seen = new Set(imported.map((s) => s.id))
  const others = (await listGlobal()).filter((s) => !seen.has(s.id))
  return [...own, ...imported, ...others].filter((s) => !s.missing)
}

/** Pastas com SKILL.md dentro da pasta escolhida (ela mesma, ou as subpastas diretas). */
async function skillFolders(
  dir: string,
  check: (path: string) => Promise<void> = async () => undefined
): Promise<string[]> {
  await check(join(dir, SKILL_FILE))
  if (await isFile(join(dir, SKILL_FILE))) return [dir]
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const found: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    await check(join(dir, entry.name, SKILL_FILE))
    if (await isFile(join(dir, entry.name, SKILL_FILE))) {
      found.push(join(dir, entry.name))
    }
  }
  return found
}

async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null))?.isFile() === true
}

/**
 * Adiciona skills a partir de um caminho escolhido pelo usuário.
 * - Pasta com SKILL.md: uma skill.
 * - Pasta cujas subpastas têm SKILL.md (ex.: ~/.claude/skills): uma skill por subpasta.
 * - Arquivo .md: uma skill; um SKILL.md vale pela pasta dele (com os arquivos auxiliares).
 * Adicionar o mesmo caminho de novo no mesmo lugar devolve a skill que já existe.
 * `byAgent`: foi um agente que acabou de escrever o arquivo.
 */
export async function add(
  path: string,
  projectId: string | null,
  byAgent = false
): Promise<Skill[]> {
  const full = resolve(path)
  const paths = await skillPaths(full)
  const limits = byAgent
    ? await Promise.all(paths.map(async (p) => ({ file: await realpath(instructionsOf(p)) })))
    : []
  return store(paths, projectId, byAgent, limits)
}

/** O que um agente quer adicionar, sem adicionar nada: o app decide se precisa do dono. */
export async function inspect(path: string, projectPath: string): Promise<FoundSkill[]> {
  await refuseNetwork(path, projectPath)
  const paths = await skillPaths(resolve(path), (p) => refuseNetwork(p, projectPath))
  const root = await realLocalPath(projectPath, projectPath)
  return Promise.all(
    paths.map(async (p) => {
      const file = await realLocalPath(instructionsOf(p), projectPath)
      return { path: p, file, inside: isInside(root, file) }
    })
  )
}

/** Adiciona o que `inspect` achou. As de fora do projeto valem só para o arquivo que o dono viu. */
export function addFound(found: FoundSkill[], projectId: string): Promise<Skill[]> {
  return store(
    found.map((f) => f.path),
    projectId,
    false,
    found.map((f) => (f.inside ? 'project' : { file: f.file }))
  )
}

async function skillPaths(
  full: string,
  check?: (path: string) => Promise<void>
): Promise<string[]> {
  const info = await stat(full).catch(() => null)
  if (!info) throw new Error(`Não encontrei: ${full}`)

  let paths: string[]
  if (info.isDirectory()) {
    paths = await skillFolders(full, check)
    if (paths.length === 0) {
      throw new Error(`A pasta não tem um ${SKILL_FILE} (nem subpastas com um): ${full}`)
    }
  } else {
    if (!/\.(md|markdown|txt)$/i.test(full)) {
      throw new Error('Escolha um arquivo de texto com as instruções da skill (.md).')
    }
    paths = [basename(full).toUpperCase() === SKILL_FILE.toUpperCase() ? dirname(full) : full]
  }
  return paths
}

async function store(
  paths: string[],
  projectId: string | null,
  byAgent: boolean,
  limits: NonNullable<StoredSkill['limit']>[]
): Promise<Skill[]> {
  const data = await load()
  const result: StoredSkill[] = []
  const added: StoredSkill[] = []
  for (const [i, p] of paths.entries()) {
    const limit = limits[i]
    const existing = [...data.skills, ...added].find(
      (s) => s.projectId === projectId && samePath(s.path, p)
    )
    if (existing) {
      if (!limit && !byAgent) decided(powerKey.one('skill', existing.id))
      if (byAgent) existing.byAgent = true
      // Adicionada pelo dono, ela fica livre, e um agente não a prende de novo.
      if (!limit) delete existing.limit
      else if (existing.limit) existing.limit = limit
      result.push(existing)
      continue
    }
    const stored: StoredSkill = {
      id: randomUUID(),
      path: p,
      projectId,
      ...(byAgent ? { byAgent } : {}),
      ...(limit ? { limit } : {})
    }
    added.push(stored)
    result.push(stored)
  }
  await save({ ...data, skills: [...data.skills, ...added] })
  return Promise.all(result.map(describe))
}

export async function openForEdit(id: string): Promise<OpenedSkill> {
  const stored = (await load()).skills.find((s) => s.id === id)
  if (!stored) throw new Error('Esta skill não está mais no app.')
  const file = await allowedFile(stored).catch(() => {
    throw new Error('Esta skill agora aponta para um arquivo que você não autorizou.')
  })
  const whole = await readFile(file, 'utf8').catch((err) => {
    throw new Error(`Não deu para ler ${file}: ${fileReason(err)}`)
  })
  const { meta, body } = parseFrontmatter(whole)
  const others =
    instructionsOf(stored.path) === stored.path
      ? 0
      : (await readdir(stored.path).catch(() => [])).length - 1
  return {
    file,
    whole,
    projectId: stored.projectId,
    others: Math.max(0, others),
    draft: {
      name: meta.name || fallbackName(stored.path),
      description: meta.description ?? '',
      text: body.trim().replace(/\r\n?/g, '\n')
    }
  }
}

export async function find(id: string): Promise<Skill> {
  const stored = (await load()).skills.find((s) => s.id === id)
  if (!stored) throw new Error('Esta skill não está mais no app.')
  return describe(stored)
}

/** Por que um arquivo não abriu ou não gravou, sem o código do Windows. */
export function fileReason(err: unknown): string {
  switch ((err as NodeJS.ErrnoException).code) {
    case 'ENOENT':
      return 'o arquivo não existe mais'
    case 'EPERM':
    case 'EACCES':
    case 'EROFS':
      return 'o Windows não deixa mudar este arquivo'
    case 'EBUSY':
      return 'outro programa está usando o arquivo'
    case 'ENOSPC':
      return 'o disco está cheio'
    default:
      return err instanceof Error ? err.message : String(err)
  }
}

/**
 * Grava uma skill nova. O app escolhe a pasta: a do projeto (.claude/skills, onde o Claude Code
 * a procura) ou, para todos os projetos, uma pasta própria do The Tree, para não mudar o Claude
 * Code fora dele. Nome repetido ganha um número, sem tocar na que já existe.
 */
export async function createFile(
  draft: SkillDraft,
  projectId: string | null,
  byAgent = false
): Promise<{ skill: Skill; file: string }> {
  const project = projectId === null ? null : await projects.get(projectId)
  if (projectId !== null && !project) throw new Error('Este projeto não existe mais.')
  const home = project?.path ?? app.getPath('userData')
  const root = project ? join(home, '.claude', 'skills') : join(home, 'skills')
  await mkdir(root, { recursive: true })
  // Um atalho no lugar da pasta levaria a gravação para fora do projeto.
  if (!isInside(await realLocalPath(home, home), await realLocalPath(root, home))) {
    throw new Error('A pasta .claude\\skills deste projeto aponta para fora dele.')
  }
  const base = slug(draft.name)
  for (let n = 1; ; n++) {
    const dir = join(root, n === 1 ? base : `${base}-${n}`)
    try {
      await mkdir(dir)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST' && !byAgent && n < 100) continue
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error(`Já existe uma skill em ${dir}. Edite o arquivo ou use outro nome.`)
      }
      throw err
    }
    const file = join(dir, SKILL_FILE)
    await writeFile(file, compose(draft), 'utf8')
    const [skill] = await add(dir, projectId, byAgent)
    return { skill, file }
  }
}

/** Tira a skill do app (o arquivo no disco fica). Uma global sai de todos os projetos. */
export async function remove(id: string): Promise<void> {
  const data = await load()
  const imports = Object.fromEntries(
    Object.entries(data.imports).map(([project, ids]) => [project, ids.filter((i) => i !== id)])
  )
  await save({ skills: data.skills.filter((s) => s.id !== id), imports })
  forget(id)
}

export async function importToProject(projectId: string, skillId: string): Promise<void> {
  const data = await load()
  if (!data.skills.some((s) => s.id === skillId && s.projectId === null)) {
    throw new Error('Esta skill global não existe mais.')
  }
  const current = data.imports[projectId] ?? []
  if (current.includes(skillId)) return
  await save({ ...data, imports: { ...data.imports, [projectId]: [...current, skillId] } })
}

export async function removeFromProject(projectId: string, skillId: string): Promise<void> {
  const data = await load()
  const current = data.imports[projectId] ?? []
  await save({
    ...data,
    imports: { ...data.imports, [projectId]: current.filter((id) => id !== skillId) }
  })
}

/** Ao remover um projeto: some com as skills locais e as importações dele. */
export async function removeProject(projectId: string): Promise<void> {
  const data = await load()
  const { [projectId]: _removed, ...imports } = data.imports
  await save({ skills: data.skills.filter((s) => s.projectId !== projectId), imports })
}

/**
 * Lê as skills escolhidas para uma mensagem. Só aceita globais e locais do
 * próprio projeto: uma skill de outro projeto é recusada.
 */
export function contents(projectId: string, ids: string[]): Promise<SkillContent[]> {
  return read(projectId, ids, false)
}

/** Skill fixa desligada até o dono conferir, sem uma versão assinada para usar no lugar. */
export class SkillWithheld extends Error {}

/**
 * O texto de uma skill fixa. Se ela mudou por fora, vale o lugar que o app assinou por último: sumir
 * com ela em silêncio soltaria o agente das proibições que ela traz.
 */
export async function fixedContents(projectId: string, id: string): Promise<SkillContent> {
  return (await read(projectId, [id], true))[0]
}

async function read(projectId: string, ids: string[], fixed: boolean): Promise<SkillContent[]> {
  const data = await load()
  const result: SkillContent[] = []
  for (const id of ids) {
    let stored = data.skills.find((s) => s.id === id)
    const key = powerKey.one('skill', id)
    const held = isHeld(id)
    if (fixed && held) {
      const before = offOf(key)?.before as StoredSkill | null | undefined
      if (before) stored = before
      else if (quietOf(key) === undefined) throw new SkillWithheld()
    }
    if (!stored || (stored.projectId !== null && stored.projectId !== projectId)) {
      throw new Error('Esta skill não está disponível neste projeto.')
    }
    const file = instructionsOf(stored.path)
    if (held && !(fixed && offOf(key)?.before)) {
      throw new Error(`A skill "${fallbackName(stored.path)}" está desligada até você conferir.`)
    }
    let text: string
    try {
      text = await readInstructions(stored)
    } catch (err) {
      if (err instanceof SkillMoved) {
        throw new Error(
          `A skill em ${file} agora aponta para um arquivo que você não autorizou. Se quiser usá-la, adicione de novo na aba Skills.`
        )
      }
      throw new Error(`Não consegui ler a skill em ${file}. Ela foi movida ou apagada?`)
    }
    const { meta, body } = parseFrontmatter(text)
    result.push({
      name: meta.name || fallbackName(stored.path),
      file,
      dir: file === stored.path ? dirname(file) : stored.path,
      body: body.trim().slice(0, SKILL_MAX)
    })
  }
  return result
}
