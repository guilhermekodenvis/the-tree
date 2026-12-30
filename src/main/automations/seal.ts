// Impressão digital do que uma automação faz. O dono dá um poder a ela (hoje, usar as contas
// dele em alguns sites) vendo o conteúdo de agora; mudou qualquer parte, por quem for, o poder
// fica suspenso até ele confirmar o conteúdo novo na tela.
//
// Entram os passos inteiros, o texto de cada skill usada (lida do disco na hora: ela muda sem
// ninguém mexer na automação) e para onde vão os e-mails de cada conector.
// Limite honesto: arquivos do projeto que o agente lê durante a execução não entram.
import { createHash } from 'node:crypto'
import { STEP_LABELS, walk, type ContentSeal, type Step } from '../../shared/automation'
import type { NoteChange } from '../../shared/types'
import { oneLine, visible } from '../agents/text'
import * as connectors from '../connectors/store'
import * as skills from '../skills/store'

const hash = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')
export { hash as digest }

export const skillPrint = (skill: skills.SkillContent): string =>
  hash([skill.name, skill.file, skill.body])

/** O conteúdo como está agora, com a impressão dele. */
export async function sealOf(projectId: string, steps: Step[]): Promise<ContentSeal> {
  const skillIds = new Set<string>()
  const connectorIds = new Set<string>()
  walk(steps, (step) => {
    if (step.kind === 'agent') for (const id of step.skills) skillIds.add(id)
    if (step.kind === 'email' && step.connectorId) connectorIds.add(step.connectorId)
  })
  const used: ContentSeal['skills'] = []
  for (const id of [...skillIds].sort()) {
    const [skill] = await skills.contents(projectId, [id]).catch(() => [])
    used.push({ id, name: skill?.name ?? id, print: skill ? skillPrint(skill) : 'ausente' })
  }
  const mail: ContentSeal['connectors'] = []
  for (const id of [...connectorIds].sort()) {
    const found = await connectors.get(id)
    mail.push({ id, account: found ? `${found.user} em ${found.host}:${found.port}` : 'removido' })
  }
  return {
    print: hash([steps, used.map(({ id, print }) => [id, print]), mail]),
    steps: structuredClone(steps),
    skills: used,
    connectors: mail
  }
}

const FIELDS: Record<string, string> = {
  name: 'Nome',
  agent: 'IA',
  model: 'Modelo',
  effort: 'Esforço',
  prompt: 'Pedido',
  output: 'Resposta',
  condition: 'Condição',
  code: 'Código',
  mode: 'Repetição',
  list: 'Lista',
  count: 'Vezes',
  item: 'Item',
  index: 'Contador',
  connectorId: 'Conector',
  to: 'Para',
  subject: 'Assunto',
  body: 'Texto',
  message: 'Mensagem',
  type: 'Tipo',
  value: 'Valor',
  variable: 'Variável',
  columnId: 'Coluna',
  skills: 'Skills'
}

interface Line {
  key: string
  label: string
  /** Campo e valor por extenso, um por item. */
  fields: string[]
}

/** O valor de um campo, sem os termos do arquivo ("null", chaves e aspas). */
function said(value: unknown): string {
  if (value === null || value === undefined) return 'o padrão'
  if (typeof value === 'string') return value || '(vazio)'
  if (Array.isArray(value)) return value.map(said).join(', ') || '(nenhuma)'
  if (typeof value === 'object') {
    return Object.entries(value)
      .map(([key, v]) => `${(FIELDS[key] ?? key).toLowerCase()} ${said(v)}`)
      .join(', ')
  }
  return String(value)
}

/** Cada passo por extenso, com todos os campos, na ordem em que aparece. */
function lines(seal: ContentSeal): Line[] {
  const names = new Map(seal.skills.map((s) => [s.id, s.name]))
  const seen = new Map<string, number>()
  const found: Line[] = []
  walk(seal.steps, (step) => {
    // Um agente poderia repetir o id para esconder um passo atrás de outro.
    const times = (seen.get(step.id) ?? 0) + 1
    seen.set(step.id, times)
    const fields = Object.entries(step)
      // Os passos de dentro entram sozinhos; a posição deles está em "Ordem dos passos".
      .filter(([, value]) => !(Array.isArray(value) && value.some((v) => typeof v === 'object')))
      .filter(([key]) => key !== 'id' && key !== 'kind')
      .map(([key, value]) => {
        const named =
          key === 'skills' && Array.isArray(value) ? value.map((id) => names.get(id) ?? id) : value
        return `${FIELDS[key] ?? key}: ${visible(said(named))}`
      })
    found.push({
      key: `${step.id}#${times}`,
      label: `${STEP_LABELS[step.kind] ?? step.kind} "${visible(oneLine(step.name))}"`,
      fields
    })
  })
  return found
}

/** Tudo por extenso, com o texto inteiro de cada skill: o que o dono lê antes de ligar (S15). */
export async function contentParts(
  projectId: string,
  seal: ContentSeal
): Promise<{ label: string; text: string }[]> {
  const parts = lines(seal).map(({ label, fields }) => ({ label, text: fields.join('\n') }))
  if (seal.steps.length > 1) parts.push({ label: 'Ordem dos passos', text: outline(seal.steps) })
  for (const used of seal.skills) {
    const [skill] = await skills.contents(projectId, [used.id]).catch(() => [])
    // O texto mostrado tem de ser o que entrou na impressão.
    if ((skill ? skillPrint(skill) : 'ausente') !== used.print) {
      throw new Error('Uma skill mudou agora mesmo. Abra outra vez.')
    }
    parts.push({
      label: `Skill "${visible(oneLine(used.name))}"`,
      text: skill ? visible(skill.body) : 'O arquivo dela não foi encontrado.'
    })
  }
  for (const mail of seal.connectors) parts.push({ label: 'Conta que envia os e-mails', text: mail.account })
  return parts
}

const outline = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(outline).join(' ')}]`
  if (!value || typeof value !== 'object') return ''
  const step = value as Record<string, unknown>
  const inner = Object.entries(step)
    .filter(([, v]) => Array.isArray(v) && v.some((x) => typeof x === 'object'))
    .map(([key, v]) => `${key}${outline(v)}`)
  return `${visible(oneLine(String(step.name)))}${inner.join('')}`
}

/** O que mudou entre o conteúdo confirmado e o de agora, para o dono ler. */
export function changesBetween(before: ContentSeal, now: ContentSeal): NoteChange[] {
  if (before.print === now.print) return []
  const changes: NoteChange[] = []
  const [old, fresh] = [lines(before), lines(now)]
  const oldByKey = new Map(old.map((l) => [l.key, l]))
  const newKeys = new Set(fresh.map((l) => l.key))
  for (const line of fresh) {
    const was = oldByKey.get(line.key)
    if (!was) changes.push({ label: `Passo novo: ${line.label}`, before: '', after: line.fields.join('\n') })
    else {
      // Só o que mudou: o dono não precisa achar a diferença no meio do passo inteiro.
      const before = was.fields.filter((f) => !line.fields.includes(f)).join('\n')
      const after = line.fields.filter((f) => !was.fields.includes(f)).join('\n')
      if (before || after) changes.push({ label: line.label, before, after })
    }
  }
  for (const line of old) {
    if (!newKeys.has(line.key)) {
      changes.push({ label: `Passo tirado: ${line.label}`, before: line.fields.join('\n'), after: '' })
    }
  }
  const [from, to] = [outline(before.steps), outline(now.steps)]
  if (from !== to) changes.push({ label: 'Ordem dos passos', before: from, after: to })
  for (const skill of now.skills) {
    const was = before.skills.find((s) => s.id === skill.id)
    if (was && was.print !== skill.print) {
      changes.push({
        label: `Skill "${visible(oneLine(skill.name))}"`,
        after: 'O texto dela mudou. Leia na aba Skills antes de confirmar.'
      })
    }
  }
  for (const mail of now.connectors) {
    const was = before.connectors.find((c) => c.id === mail.id)
    if (was && was.account !== mail.account) {
      changes.push({ label: 'Conta de e-mail', before: was.account, after: mail.account })
    }
  }
  // Nunca pedir um sim sem dizer nada.
  if (changes.length === 0) {
    changes.push({
      label: 'Automação inteira',
      before: visible(JSON.stringify(before.steps, null, 2)),
      after: visible(JSON.stringify(now.steps, null, 2))
    })
  }
  return changes
}
