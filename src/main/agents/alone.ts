// Uma pergunta solta ao Claude: sem ferramentas, sem MCP, sem configurações do usuário e sem
// sessão gravada. Só lê o texto que vai e devolve texto. É assim que o resumo da conversa e o
// estúdio de skills falam com a IA. O ChatGPT não serve aqui: ele lê o disco.
import { tmpdir } from 'node:os'
import { agentErrorText } from '../../shared/agent-errors'
import { limitText } from '../../shared/usage'
import { knownReset, limitReached } from '../usage/state'
import { claudeExecutable } from './engines'

const TIMEOUT_MS = 5 * 60 * 1000

export interface Alone {
  /** Apelido do modelo ("sonnet" acompanha os lançamentos sozinho). */
  model: string
  effort: 'low' | 'medium'
  /** Pasta onde o processo abre. Ninguém lê nada dela, mas o teste de skill usa uma vazia. */
  cwd?: string
  signal?: AbortSignal
  /** O texto do limite de uso muda conforme quem pergunta. */
  limit?(resetsAt: number | null, now: number): string
}

export interface AloneAnswer {
  text: string
  /** Tokens que o Claude informou ao terminar. */
  usage?: unknown
}

/** Tudo o que a IA pode usar numa pergunta solta: nada. O teste confere esta lista. */
export const NOTHING = {
  tools: [] as string[],
  mcpServers: {},
  mcpServersDelivery: 'initialize' as const,
  strictMcpConfig: true,
  settingSources: [] as [],
  persistSession: false,
  maxTurns: 1,
  permissionMode: 'default' as const
}

type Pretend = (text: string) => Promise<string>
let pretend: Pretend | null = null
/** Só para os testes e para o simulador: responde no lugar do Claude. */
export function pretendAlone(answer: Pretend | null): void {
  pretend = answer
}

export async function askAlone(text: string, how: Alone): Promise<AloneAnswer> {
  how.signal?.throwIfAborted()
  if (pretend) {
    const answer = await pretend(text)
    how.signal?.throwIfAborted()
    return { text: answer }
  }
  const { query } = await import('@anthropic-ai/claude-agent-sdk')
  const run = query({
    prompt: text,
    options: {
      ...NOTHING,
      cwd: how.cwd ?? tmpdir(),
      pathToClaudeCodeExecutable: claudeExecutable(),
      model: how.model,
      effort: how.effort,
      env: { ...process.env, ENABLE_CLAUDEAI_MCP_SERVERS: 'false' },
      canUseTool: async () => ({ behavior: 'deny', message: 'Aqui não há ferramentas.' })
    }
  })
  const stop = (): void => run.close()
  how.signal?.addEventListener('abort', stop)
  const timer = setTimeout(stop, TIMEOUT_MS)
  let out = ''
  let usage: unknown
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
          throw new Error(
            how.limit
              ? how.limit(resetsAt, Date.now())
              : limitText('claude', resetsAt, Date.now())
          )
        }
        if (message.error) {
          throw new Error(agentErrorText('claude', { code: message.error, text: out }))
        }
      }
      if (message.type === 'result') {
        if (message.subtype !== 'success') {
          const text = message.errors.filter((line) => !line.startsWith('[')).join('; ')
          throw new Error(agentErrorText('claude', { code: message.subtype, text }))
        }
        usage = { ...message.usage, custo: message.total_cost_usd }
        break
      }
    }
  } finally {
    clearTimeout(timer)
    how.signal?.removeEventListener('abort', stop)
    run.close()
  }
  how.signal?.throwIfAborted()
  return { text: out.trim(), usage }
}
