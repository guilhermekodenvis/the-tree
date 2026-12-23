// Uso da conta do Claude, pela consulta que alimenta o comando /usage do Claude Code.
//
// A consulta é EXPERIMENTAL no Agent SDK (o nome dela diz isso) e pode mudar ou sumir sem
// aviso: tudo o que depende do formato dela fica neste arquivo, e qualquer surpresa vira
// falha de leitura ("sem dado" no medidor), nunca erro na tela.
//
// Não gasta limite: é uma pergunta à conta, sem mensagem para o modelo (conferido em
// 23/12/2026: custo 0 e nenhum modelo usado). Usa uma conversa já aberta, se houver; senão,
// abre o Claude Code por um instante, sem mandar nada.
import type { Query } from '@anthropic-ai/claude-agent-sdk'
import { tmpdir } from 'node:os'
import type { UsageWindow } from '../../shared/usage'
import { claudeExecutable } from '../agents/engines'

const TIMEOUT_MS = 20_000

interface RawWindow {
  utilization?: number | null
  resets_at?: string | null
}

function windowOf(
  raw: unknown,
  base: Pick<UsageWindow, 'kind' | 'hours' | 'model'>
): UsageWindow[] {
  const { utilization, resets_at: resets } = (raw ?? {}) as RawWindow
  if (typeof utilization !== 'number' || !Number.isFinite(utilization)) return []
  const at = typeof resets === 'string' ? Date.parse(resets) : NaN
  return [{ ...base, percent: utilization, resetsAt: Number.isFinite(at) ? at : null }]
}

async function ask(query: Query): Promise<UsageWindow[]> {
  // skipBehaviors: sem isso ele varre todas as conversas da semana e leva mais de 10 s.
  const usage = await query.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
    skipBehaviors: true
  })
  const limits = usage.rate_limits
  if (!limits) throw new Error('A conta não informou os limites.')
  // Sem internet, o Claude Code responde com o último valor que guardou, sem avisar. Só a
  // resposta da conta traz a lista `limits`; sem ela, o número pode ser velho.
  if (!Array.isArray((limits as { limits?: unknown }).limits)) {
    throw new Error('Resposta guardada, não da conta.')
  }
  const windows = [
    ...windowOf(limits.five_hour, { kind: 'session', hours: 5 }),
    ...windowOf(limits.seven_day, { kind: 'week' }),
    ...windowOf(limits.seven_day_opus, { kind: 'model', model: 'Opus' }),
    ...windowOf(limits.seven_day_sonnet, { kind: 'model', model: 'Sonnet' })
  ]
  for (const row of Array.isArray(limits.model_scoped) ? limits.model_scoped : []) {
    const model = String(row?.display_name ?? '')
    if (!model || windows.some((w) => w.model === model)) continue
    windows.push(...windowOf(row, { kind: 'model', model }))
  }
  if (windows.length === 0) throw new Error('A conta não informou nenhuma janela.')
  return windows
}

function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('O Claude não respondeu o uso.')), TIMEOUT_MS)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

/** `open`: uma conversa já aberta, para não iniciar outro Claude Code. */
export async function readClaudeUsage(open: Query | null): Promise<UsageWindow[]> {
  if (open) return withTimeout(ask(open))
  const { query } = await import('@anthropic-ai/claude-agent-sdk')
  const env = { ...process.env }
  // Uma chave no ambiente faria o Claude Code ignorar o login da assinatura.
  delete env.ANTHROPIC_API_KEY
  const idle = (async function* () {
    await new Promise(() => undefined)
  })()
  const temporary = query({
    prompt: idle as AsyncIterable<never>,
    options: {
      cwd: tmpdir(),
      env,
      settingSources: [],
      persistSession: false,
      tools: [],
      pathToClaudeCodeExecutable: claudeExecutable()
    }
  })
  try {
    return await withTimeout(ask(temporary))
  } finally {
    temporary.close()
  }
}
