// Catálogo de modelos: o que o Claude Code e o Codex dizem que dá para usar, para os
// menus de modelo e esforço nunca ficarem para trás (pedido do dono: não depender de
// uma versão nova do app a cada lançamento).
//
// - Claude: `supportedModels()` do Agent SDK, com o Claude Code em uso (engines.ts o
//   mantém atualizado). Os apelidos ("opus", "sonnet", "fable", "haiku") apontam para o
//   modelo mais novo de cada família: esses são os "atuais". Os demais (versões
//   anteriores) continuam valendo para quem já usa, mas saem do menu.
// - ChatGPT: `model/list` do Codex, que busca a lista na internet; os não ocultos são os
//   atuais.
//
// Guardado em <dados>/models.json e lido ao abrir o app, antes de qualquer conversa:
// assim um modelo escolhido continua valendo mesmo antes da primeira consulta. Atualiza
// ao abrir, a cada 6 horas e quando o Claude Code é atualizado.
import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { currentCatalog, setCatalog, type AgentCatalog, type Choice } from '../../shared/agents'
import { connectCodex } from './codex-rpc'
import { claudeExecutable, updateClaude } from './engines'

const REFRESH_MS = 6 * 60 * 60 * 1000
const FIRST_CHECK_MS = 15_000

/** Nomes dos esforços na tela. (Cada IA chama o "high" de um jeito na interface dela.) */
const EFFORT_LABELS: Record<string, Record<string, string>> = {
  claude: { low: 'Baixo', medium: 'Médio', high: 'Alto', xhigh: 'Extra', max: 'Máximo' },
  codex: {
    none: 'Nenhum',
    minimal: 'Mínimo',
    low: 'Baixo',
    medium: 'Médio',
    high: 'Elevado',
    xhigh: 'Muito elevado',
    max: 'Máximo',
    ultra: 'Ultra'
  }
}
const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']

function efforts(agent: 'claude' | 'codex', ids: Iterable<string>): Choice[] {
  const set = new Set(ids)
  const known = EFFORT_ORDER.filter((id) => set.has(id))
  const extra = [...set].filter((id) => !EFFORT_ORDER.includes(id))
  return [...known, ...extra].map((id) => ({ id, label: EFFORT_LABELS[agent][id] ?? id }))
}

/** Esforço padrão: o de antes (Alto no Claude, Médio no ChatGPT), se ainda existir. */
function defaultEffort(list: Choice[], preferred: string): string | null {
  return list.find((c) => c.id === preferred)?.id ?? list[0]?.id ?? null
}

function file(): string {
  return join(app.getPath('userData'), 'models.json')
}

/** Lê o catálogo guardado (síncrono: roda ao abrir, antes de qualquer conversa). */
export function loadCatalog(): void {
  try {
    const saved = JSON.parse(readFileSync(file(), 'utf8')) as { agents?: AgentCatalog[] }
    if (Array.isArray(saved.agents)) setCatalog(saved.agents)
  } catch {
    // Primeira vez: fica a lista que veio com o app até a primeira consulta.
  }
}

/** Modelos do Claude Code indicado (o em uso, ou um novo sendo testado). */
export async function claudeCatalog(exe = claudeExecutable()): Promise<AgentCatalog> {
  const { query } = await import('@anthropic-ai/claude-agent-sdk')
  const env = { ...process.env }
  // Uma chave no ambiente faria o Claude Code ignorar o login da assinatura.
  delete env.ANTHROPIC_API_KEY
  // Sem mensagem: a sessão só abre para responder a lista e é fechada em seguida.
  const idle = (async function* () {
    await new Promise(() => undefined)
  })()
  const q = query({
    prompt: idle as AsyncIterable<never>,
    options: {
      cwd: tmpdir(),
      env,
      settingSources: [],
      persistSession: false,
      tools: [],
      pathToClaudeCodeExecutable: exe
    }
  })
  try {
    const rows = await Promise.race([
      q.supportedModels(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('O Claude Code não respondeu a lista.')), 60_000)
      )
    ])
    const seen = new Map<string, Choice>()
    const recent = new Set<string>()
    const effortIds = new Set<string>()
    let defaultModel: string | null = null
    const newestOf = new Map<string, string>()
    for (const row of rows) {
      const id = row.resolvedModel ?? row.value
      if (!id.startsWith('claude-')) continue
      if (row.value === 'default') {
        defaultModel = id
        continue
      }
      // Apelido ("opus", "sonnet"...) = o mais novo da família.
      const alias = !row.value.startsWith('claude-')
      if (alias) {
        recent.add(id)
        newestOf.set(row.value, id)
      }
      if (!seen.has(id) || alias) seen.set(id, { id, label: row.displayName })
      if (alias) for (const e of row.supportedEffortLevels ?? []) effortIds.add(e)
    }
    const models = [...seen.values()].map((c) => ({
      ...c,
      ...(recent.has(c.id) ? {} : { recent: false })
    }))
    if (models.length === 0) throw new Error('O Claude Code devolveu uma lista vazia.')
    // Os atuais primeiro, na ordem do Claude Code.
    models.sort((a, b) => Number(a.recent === false) - Number(b.recent === false))
    const list = efforts('claude', effortIds)
    // Padrão das conversas novas: o mais novo da família que o Claude Code recomenda
    // (ele pode recomendar o Opus 5.5 com o 5.6 já lançado; o dono quer sempre o novo).
    const family = defaultModel ? /^claude-([a-z]+)-/.exec(defaultModel)?.[1] : undefined
    const preferred = (family && newestOf.get(family)) ?? defaultModel
    return {
      agent: 'claude',
      models,
      efforts: list,
      defaults: {
        model: preferred && seen.has(preferred) ? preferred : models[0].id,
        effort: defaultEffort(list, 'high')
      }
    }
  } finally {
    q.close()
  }
}

interface CodexModel {
  id: string
  model: string
  displayName: string
  hidden: boolean
  isDefault: boolean
  supportedReasoningEfforts: { reasoningEffort: string }[]
}

/** Modelos do Codex (ele busca na internet; usa a conta do ChatGPT do computador). */
async function codexCatalog(): Promise<AgentCatalog> {
  const rpc = connectCodex(tmpdir(), {
    onRequest: () => undefined,
    onNotification: () => undefined,
    onExit: () => undefined
  })
  try {
    await rpc.request('initialize', {
      clientInfo: { name: 'the-tree', title: 'The Tree', version: app.getVersion() },
      capabilities: null
    })
    rpc.notify('initialized')
    const rows: CodexModel[] = []
    let cursor: string | null = null
    do {
      const page: { data: CodexModel[]; nextCursor: string | null } = await rpc.request(
        'model/list',
        cursor ? { cursor } : {}
      )
      rows.push(...page.data)
      cursor = page.nextCursor
    } while (cursor && rows.length < 200)
    // "GPT-6.3-Astra" vira "6.3 Astra", como o app já mostrava.
    const label = (name: string): string => name.replace(/^GPT[-\s]?/i, '').replace(/-/g, ' ')
    const models: Choice[] = rows.map((m) => ({
      id: m.model || m.id,
      label: label(m.displayName),
      ...(m.hidden ? { recent: false } : {})
    }))
    if (models.length === 0) throw new Error('O Codex devolveu uma lista vazia.')
    const list = efforts(
      'codex',
      rows
        .filter((m) => !m.hidden)
        .flatMap((m) => m.supportedReasoningEfforts.map((e) => e.reasoningEffort))
    )
    const preferred = rows.find((m) => m.isDefault && !m.hidden) ?? rows.find((m) => !m.hidden)
    return {
      agent: 'codex',
      models,
      efforts: list,
      defaults: {
        model: preferred ? preferred.model || preferred.id : models[0].id,
        effort: defaultEffort(list, 'medium')
      }
    }
  } finally {
    rpc.close()
  }
}

let onChange: (list: AgentCatalog[]) => void = () => undefined
let refreshing: Promise<void> | null = null

/** Consulta os dois agentes; o que falhar fica como estava. Avisa a tela se mudou. */
export function refreshCatalog(): Promise<void> {
  refreshing ??= (async () => {
    const results = await Promise.allSettled([claudeCatalog(), codexCatalog()])
    const fresh = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
    for (const r of results) {
      if (r.status === 'rejected') console.error('Falha ao ler os modelos:', r.reason)
    }
    if (fresh.length === 0) return
    const before = JSON.stringify(currentCatalog())
    setCatalog(fresh)
    const after = currentCatalog()
    if (JSON.stringify(after) === before) return
    await mkdir(app.getPath('userData'), { recursive: true })
    await writeFile(
      `${file()}.tmp`,
      JSON.stringify({ updatedAt: Date.now(), agents: after }, null, 2),
      'utf8'
    )
    await rename(`${file()}.tmp`, file())
    onChange(after)
  })().finally(() => {
    refreshing = null
  })
  return refreshing
}

/** Atualiza o Claude Code (se houver versão nova) e depois a lista de modelos. */
async function cycle(): Promise<void> {
  try {
    // A versão nova só vale se conseguir listar os modelos.
    await updateClaude(async (exe) => {
      await claudeCatalog(exe)
    })
  } catch (err) {
    console.error('Falha ao atualizar o Claude Code:', err)
  }
  await refreshCatalog().catch((err) => console.error('Falha ao ler os modelos:', err))
}

/** Começa as consultas (logo depois de abrir e a cada 6 horas). */
export function startCatalog(changed: (list: AgentCatalog[]) => void): void {
  onChange = changed
  setTimeout(() => void cycle(), FIRST_CHECK_MS)
  setInterval(() => void cycle(), REFRESH_MS)
}
