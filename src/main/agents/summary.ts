// "Resumo em tempo real" de cada conversa (painel ao lado do chat).
//
// Depois de cada resposta do agente, uma IA reescreve o resumo: parte do resumo atual
// (com o que você editou à mão), lê a conversa e agrega o que mudou, focando em
// decisões (inclusive as repensadas), no que está sendo construído e em números.
//
// Quem escreve é sempre o Claude (Sonnet, esforço baixo), numa chamada separada, sem
// ferramentas, sem MCP e sem gravar sessão: só lê o texto e devolve o resumo. Assim
// funciona igual para conversas com o Claude e com o ChatGPT e não mexe em nada do
// projeto.
//
// Uma atualização por conversa de cada vez. Se você editar o resumo enquanto a IA
// escreve, o texto dela não passa por cima do seu: ela roda de novo a partir dele.
import { tmpdir } from 'node:os'
import type { ChatItem, ConversationRecord, ConversationSummary } from '../../shared/types'
import { clip } from './describe'
import { claudeExecutable } from './engines'
import { summaryLimitText } from '../../shared/usage'
import { knownReset, limitReached } from '../usage/state'
import * as history from './history'

/**
 * Modelo do resumo: rápido e bom de texto. O apelido "sonnet" é o Sonnet mais novo que
 * o Claude Code conhece, então acompanha os lançamentos sozinho.
 */
const SUMMARY_MODEL = 'sonnet'
/** Quanto da conversa vai para a IA (o começo antigo já está no resumo atual). */
const MAX_TRANSCRIPT = 60_000
const TIMEOUT_MS = 3 * 60 * 1000
/** Espera um pouco depois da resposta: várias respostas seguidas viram uma atualização. */
const DEBOUNCE_MS = 1500

type Emit = (change: {
  projectId: string
  conversationId: string
  summary: ConversationSummary
}) => void

/** A conversa como texto corrido, do jeito que a IA do resumo lê. */
function transcript(items: ChatItem[]): string {
  const lines: string[] = []
  for (const item of items) {
    switch (item.kind) {
      case 'user': {
        // Não chegou ao agente: não faz parte da conversa.
        if (item.unsent) break
        const skills = item.skills?.length ? ` [skills: ${item.skills.join(', ')}]` : ''
        lines.push(`### Usuário${skills}\n${item.text}`)
        break
      }
      case 'assistant':
        lines.push(`### Agente\n${item.text}`)
        break
      case 'tool':
        lines.push(`(o agente usou ${item.name}: ${clip(item.detail, 200)})`)
        break
      case 'note':
      case 'error':
        lines.push(`(aviso: ${clip(item.text, 300)})`)
        break
    }
  }
  const text = lines.join('\n\n')
  return text.length > MAX_TRANSCRIPT
    ? `(… início da conversa cortado; ele já está no resumo atual)\n\n${text.slice(-MAX_TRANSCRIPT)}`
    : text
}

function prompt(record: ConversationRecord): string {
  const current = record.summary?.text.trim() ?? ''
  const generated = record.summary?.generated.trim() ?? ''
  const edited = current !== generated
  return [
    'Você mantém o "Resumo em tempo real" de uma conversa entre um usuário e um agente de IA ' +
      'que trabalha num projeto. Reescreva o resumo para que ele reflita a conversa inteira até agora.',
    '',
    'Regras:',
    '- Parta do resumo atual e AGREGUE: mantenha o que continua valendo, atualize o que mudou e ' +
      'acrescente o que é novo. Não comece do zero.',
    '- Foque em: objetivo; o que está sendo construído; decisões tomadas; decisões repensadas ' +
      '(mostre a mudança, ex.: "~~antes~~ → agora", com o motivo); números relevantes (valores, ' +
      'prazos, quantidades, versões); pendências e próximos passos.',
    '- Se o usuário editou o resumo à mão, as mudanças dele valem como decisões dele: preserve o ' +
      'conteúdo e a intenção delas, mesmo que a conversa não as repita. Só mude o que ele editou se a ' +
      'conversa depois disser claramente outra coisa, e então registre como decisão repensada.',
    '- Português do Brasil, frases curtas, em Markdown, com estas seções (omita as vazias): ' +
      '## Objetivo, ## O que está sendo construído, ## Decisões, ## Decisões repensadas, ' +
      '## Números relevantes, ## Pendências e próximos passos.',
    '- Responda SÓ com o resumo, sem introdução nem comentários.',
    '',
    '<resumo_atual>',
    current || '(ainda não há resumo)',
    '</resumo_atual>',
    ...(edited && generated
      ? [
          '',
          'O usuário editou o resumo à mão. Esta era a versão que a IA tinha escrito antes da edição ' +
            '(compare com o resumo atual para ver o que ele mudou):',
          '<versao_da_ia_antes_da_edicao>',
          generated,
          '</versao_da_ia_antes_da_edicao>'
        ]
      : []),
    '',
    '<conversa>',
    transcript(record.items),
    '</conversa>'
  ].join('\n')
}

const lastAnswer = (items: ChatItem[]): string | undefined =>
  items.findLast((item) => item.kind === 'assistant')?.id

/** Já houve resposta do agente depois do que o resumo conta. */
export function summaryIsLate(record: ConversationRecord): boolean {
  if (!record.summary) return true
  const { covers, updatedAt } = record.summary
  if (covers !== undefined) return covers !== lastAnswer(record.items)
  // Resumos de antes da 0.1.7 não dizem o que contam: vale a data (gravar o próprio
  // resumo também mexe na data da conversa, daí a folga).
  return record.updatedAt > (updatedAt ?? 0) + 2000
}

/** Pede o resumo ao Claude, sem ferramentas. */
async function ask(text: string): Promise<string> {
  const { query } = await import('@anthropic-ai/claude-agent-sdk')
  const run = query({
    prompt: text,
    options: {
      cwd: tmpdir(),
      pathToClaudeCodeExecutable: claudeExecutable(),
      model: SUMMARY_MODEL,
      effort: 'low',
      // Nada de ferramentas, MCPs, configurações do usuário nem sessão gravada: é só
      // ler e escrever texto.
      tools: [],
      mcpServers: {},
      mcpServersDelivery: 'initialize',
      strictMcpConfig: true,
      settingSources: [],
      persistSession: false,
      maxTurns: 1,
      env: { ...process.env, ENABLE_CLAUDEAI_MCP_SERVERS: 'false' },
      canUseTool: async () => ({ behavior: 'deny', message: 'O resumo não usa ferramentas.' })
    }
  })
  const timer = setTimeout(() => run.close(), TIMEOUT_MS)
  let out = ''
  let limitResetsAt: number | null = null
  try {
    for await (const message of run) {
      if (message.type === 'rate_limit_event') {
        const { status, resetsAt } = message.rate_limit_info
        limitResetsAt = status === 'rejected' && resetsAt ? resetsAt * 1000 : null
      }
      if (message.type === 'assistant') {
        for (const block of message.message.content) if (block.type === 'text') out += block.text
        if (message.error === 'rate_limit') {
          const resetsAt = limitResetsAt ?? knownReset('claude')
          limitReached('claude', resetsAt)
          throw new Error(summaryLimitText(resetsAt, Date.now()))
        }
        if (message.error) throw new Error(`O Claude reportou: ${message.error}`)
      }
      if (message.type === 'result') {
        if (message.subtype !== 'success') {
          throw new Error(message.errors.join('; ') || 'O Claude não terminou o resumo.')
        }
        break
      }
    }
  } finally {
    clearTimeout(timer)
    run.close()
  }
  const clean = out.trim()
  if (!clean) throw new Error('O Claude não devolveu o resumo. Tente "Atualizar agora".')
  return clean
}

interface State {
  running: boolean
  /** Pediram outra atualização enquanto esta rodava. */
  again: boolean
  timer: NodeJS.Timeout | null
  error: string | null
}

export class SummaryService {
  private states = new Map<string, State>()

  constructor(private emit: Emit) {}

  private stateOf(conversationId: string): State {
    let state = this.states.get(conversationId)
    if (!state) {
      state = { running: false, again: false, timer: null, error: null }
      this.states.set(conversationId, state)
    }
    return state
  }

  async get(projectId: string, conversationId: string): Promise<ConversationSummary> {
    const record = await history.get(projectId, conversationId)
    const state = this.states.get(conversationId)
    return {
      text: record.summary?.text ?? '',
      updatedAt: record.summary?.updatedAt ?? null,
      updating: state?.running ?? false,
      error: state?.error ?? null
    }
  }

  private async announce(projectId: string, conversationId: string): Promise<void> {
    this.emit({ projectId, conversationId, summary: await this.get(projectId, conversationId) })
  }

  /** Você editou o resumo. A versão da IA fica guardada para a próxima comparar. */
  async setByUser(
    projectId: string,
    conversationId: string,
    text: string
  ): Promise<ConversationSummary> {
    const record = await history.get(projectId, conversationId)
    const clean = String(text ?? '').slice(0, 50_000)
    await history.setSummary(projectId, conversationId, {
      text: clean,
      generated: record.summary?.generated ?? '',
      updatedAt: Date.now(),
      ...(record.summary?.covers ? { covers: record.summary.covers } : {})
    })
    const summary = await this.get(projectId, conversationId)
    this.emit({ projectId, conversationId, summary })
    return summary
  }

  /** Atualiza logo depois de uma resposta (agrupando respostas seguidas). */
  schedule(projectId: string, conversationId: string): void {
    const state = this.stateOf(conversationId)
    if (state.timer) clearTimeout(state.timer)
    state.timer = setTimeout(() => {
      state.timer = null
      void this.run(projectId, conversationId)
    }, DEBOUNCE_MS)
  }

  /** Atualiza agora (botão "Atualizar agora"). */
  async refresh(projectId: string, conversationId: string): Promise<void> {
    await this.run(projectId, conversationId)
  }

  private async run(projectId: string, conversationId: string): Promise<void> {
    const state = this.stateOf(conversationId)
    if (state.running) {
      state.again = true
      return
    }
    state.running = true
    state.error = null
    await this.announce(projectId, conversationId).catch(() => undefined)
    try {
      const record = await history.get(projectId, conversationId)
      if (!record.items.some((item) => item.kind === 'user' && !item.unsent)) return
      const base = record.summary?.text ?? ''
      const text = await ask(prompt(record))
      // Você editou enquanto a IA escrevia: não passa por cima, roda de novo a partir do seu.
      const now = await history.get(projectId, conversationId)
      if ((now.summary?.text ?? '') !== base) {
        state.again = true
        return
      }
      await history.setSummary(projectId, conversationId, {
        text,
        generated: text,
        updatedAt: Date.now(),
        covers: lastAnswer(record.items)
      })
    } catch (err) {
      state.error = err instanceof Error ? err.message : String(err)
    } finally {
      state.running = false
      await this.announce(projectId, conversationId).catch(() => undefined)
      if (state.again) {
        state.again = false
        void this.run(projectId, conversationId)
      }
    }
  }

  /** Esquece o estado de uma conversa apagada. */
  forget(conversationId: string): void {
    const state = this.states.get(conversationId)
    if (state?.timer) clearTimeout(state.timer)
    this.states.delete(conversationId)
  }
}
