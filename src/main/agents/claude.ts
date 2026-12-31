// Adaptador do Claude Code, via Claude Agent SDK.
// O SDK inicia o Claude Code como processo filho, na pasta do projeto, e usa o
// login e as configurações do Claude Code já existentes nesta máquina (~/.claude).
//
// Cada sessão é um processo de vida longa: as mensagens do usuário entram por uma
// fila e as respostas saem como um fluxo de eventos, traduzidos para AgentEvent.
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { agentErrorText } from '../../shared/agent-errors'
import type {
  CanUseTool,
  EffortLevel,
  McpServerConfig,
  Options,
  PermissionResult,
  Query,
  SDKMessage,
  SDKUserMessage
} from '@anthropic-ai/claude-agent-sdk'
import type {
  AgentEvent,
  AgentQuestion,
  AgentSettings,
  QuestionAnswers
} from '../../shared/types'
import { UNANSWERED, type AgentAdapter, type AgentTools, type ImageInput } from './adapter'
import { clip, mcpToolLabel, shortPath, treeToolDetail, treeToolLabel } from './describe'
import { claudeExecutable } from './engines'
import { limitText } from '../../shared/usage'
import { knownReset, limitReached } from '../usage/state'
import { LIMITED_TOOLS, UNREADABLE, limitedProblem } from './limited'
import { LOCAL_START_TIMEOUT_MS } from '../mcp/command'
import { redact, redacting } from '../mcp/redact'
import { OWNER_WAIT_MS, TOOL_SERVER_NAME } from '../tools/server'

type Emit = (event: AgentEvent) => void

/** Uma pergunta do AskUserQuestion como o Claude manda (sem confiar no formato). */
interface RawQuestion {
  question?: unknown
  header?: unknown
  options?: { label?: unknown; description?: unknown }[]
  multiSelect?: unknown
}

/** Fila de mensagens do usuário que o SDK consome como um iterador assíncrono. */
class MessageQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = []
  private waiting: ((result: IteratorResult<SDKUserMessage>) => void) | null = null
  private closed = false

  push(item: SDKUserMessage): void {
    if (this.closed) return
    if (this.waiting) {
      this.waiting({ value: item, done: false })
      this.waiting = null
    } else {
      this.items.push(item)
    }
  }

  close(): void {
    this.closed = true
    this.waiting?.({ value: undefined, done: true })
    this.waiting = null
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const item = this.items.shift()
        if (item) return Promise.resolve({ value: item, done: false })
        if (this.closed) return Promise.resolve({ value: undefined, done: true })
        return new Promise((resolve) => (this.waiting = resolve))
      }
    }
  }
}

interface Live {
  queue: MessageQueue
  query: Query
  emit: Emit
  cwd: string
  /** Pedidos de autorização aguardando resposta do usuário. */
  pending: Map<string, (allow: boolean) => void>
  /** Perguntas com opções (AskUserQuestion) aguardando a sua resposta. */
  questions: Map<string, (answers: QuestionAnswers | null) => void>
  /** Id da última mensagem do Claude, para agrupar os pedaços de texto. */
  messageId: string
  resumeId: string | null
  /** O usuário pediu para parar: o fim do turno não deve aparecer como erro. */
  interrupted: boolean
  stopped: boolean
  /**
   * Termina no primeiro sinal de vida do Claude Code; falha se ele acabou antes disso. A
   * fila aceita mensagens mesmo sem processo, então é isto que diz se elas chegaram.
   */
  ready: Promise<void>
  /** O Claude Code já respondeu algo; uma falha depois disso é da conversa. */
  started: boolean
  setReady(error?: Error): void
  /** Quando o limite de uso renova, se o Claude Code avisou que ele acabou. */
  limitResetsAt: number | null
  /** O erro (ou o aviso de limite) já apareceu nesta resposta: o fim dela não o repete. */
  failureShown: boolean
  /** Nome interno → nome na tela dos MCPs desta sessão (para mostrar "Meu MCP"). */
  mcpTitles: Map<string, string>
}

const live = new Map<string, Live>()

/**
 * Configuração dos MCPs para o Claude Code: os cadastrados no The Tree e liberados
 * no projeto, mais o servidor de ferramentas do app. Os segredos ficam só aqui, em
 * memória, até o Claude Code iniciar.
 */
function mcpConfig(tools: AgentTools): {
  servers: Record<string, McpServerConfig>
  allowed: string[]
} {
  const servers: Record<string, McpServerConfig> = {}
  const allowed: string[] = []
  for (const mcp of tools.mcp) {
    servers[mcp.name] =
      mcp.kind === 'local'
        ? { type: 'stdio', command: mcp.command, args: mcp.args, env: mcp.env }
        : { type: mcp.transport, url: mcp.url, headers: mcp.headers }
    // "Liberar sem perguntar": todas as ferramentas do MCP entram sem autorização.
    // Senão, cada uso passa pelo canUseTool (e o bypass da conversa continua valendo).
    if (mcp.approval === 'allow') allowed.push(`mcp__${mcp.name}`)
  }
  // Ferramentas dos conectores ligados e liberados no projeto (Google Maps,
  // Navegador), sem pedir autorização: o usuário já escolheu ligá-las.
  if (tools.treeUrl) {
    servers[TOOL_SERVER_NAME] = { type: 'http', url: tools.treeUrl, timeout: OWNER_WAIT_MS }
    allowed.push(`mcp__${TOOL_SERVER_NAME}`)
  }
  return { servers, allowed }
}

/**
 * Execução com texto de fora (S15). A conferência é feita duas vezes: no gancho, que passa por toda
 * ferramenta, até as que o Claude Code liberaria sozinho; e no pedido de autorização.
 */
export function limitedOptions(cwd: string): Partial<Options> {
  return {
    tools: LIMITED_TOOLS,
    // A busca abre muitos arquivos de uma vez: quem pula os de senha é o próprio Claude Code.
    disallowedTools: UNREADABLE,
    // Sem as regras, os ganchos e os textos de ~/.claude e do projeto.
    settingSources: [],
    persistSession: false,
    canUseTool: async (tool, input) => {
      const problem = await limitedProblem(cwd, tool, input)
      return problem ? { behavior: 'deny', message: problem } : { behavior: 'allow', updatedInput: input }
    },
    hooks: {
      PreToolUse: [
        {
          hooks: [
            async (event) => {
              if (event.hook_event_name !== 'PreToolUse') return {}
              // Um erro aqui deixaria a ferramenta seguir: vira recusa.
              const problem = await limitedProblem(
                cwd,
                event.tool_name,
                (event.tool_input ?? {}) as Record<string, unknown>
              ).catch(() => 'Não deu para conferir este pedido.')
              return problem
                ? {
                    hookSpecificOutput: {
                      hookEventName: 'PreToolUse',
                      permissionDecision: 'deny',
                      permissionDecisionReason: problem
                    }
                  }
                : {}
            }
          ]
        }
      ]
    }
  }
}

/**
 * Um Claude Code antigo demais para receber os MCPs pela entrada do processo (ver
 * mcpServersDelivery) falha com uma explicação para programadores, em inglês.
 */
const TOO_OLD = /mcpServersDelivery|too old to read MCP servers/i

function failureText(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err)
  return TOO_OLD.test(text)
    ? 'O Claude Code deste computador é antigo demais para usar os seus MCPs com segurança. Atualize o The Tree.'
    : agentErrorText('claude', { text })
}

const PATH_FIELDS = new Set(['file_path', 'path', 'notebook_path'])

/** Resumo de uma linha do que a ferramenta vai fazer, para mostrar na conversa. */
function describe(input: Record<string, unknown>, cwd: string): string {
  if (Array.isArray(input.queries)) return input.queries.join(' · ')
  for (const field of ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description']) {
    const value = input[field]
    if (typeof value === 'string' && value) {
      return PATH_FIELDS.has(field) ? shortPath(value, cwd) : value
    }
  }
  return clip(JSON.stringify(input), 300)
}

/** Títulos em português para os pedidos de autorização mais comuns. */
const REQUEST_TITLE: Record<string, string> = {
  Write: 'O Claude quer criar ou sobrescrever um arquivo',
  Edit: 'O Claude quer editar um arquivo',
  NotebookEdit: 'O Claude quer editar um notebook',
  Bash: 'O Claude quer rodar um comando',
  PowerShell: 'O Claude quer rodar um comando',
  WebFetch: 'O Claude quer acessar uma página da web',
  WebSearch: 'O Claude quer pesquisar na web'
}

/**
 * Descrição completa de um pedido de autorização: além do alvo, mostra o que
 * será gravado ou trocado, para a decisão não ser feita às cegas.
 */
function describeRequest(toolName: string, input: Record<string, unknown>, cwd: string): string {
  const text = (field: string): string | null =>
    typeof input[field] === 'string' ? (input[field] as string) : null
  const path = text('file_path')

  if (toolName === 'Write' && path !== null) {
    return clip(`${shortPath(path, cwd)}\n\n${text('content') ?? ''}`, 4000)
  }
  if (toolName === 'Edit' && path !== null) {
    const before = text('old_string') ?? ''
    const after = text('new_string') ?? ''
    return clip(`${shortPath(path, cwd)}\n\nTrocar:\n${before}\n\nPor:\n${after}`, 4000)
  }
  return clip(describe(input, cwd), 4000)
}

/** Traduz uma mensagem do SDK em eventos da interface. */
function translate(sessionId: string, session: Live, message: SDKMessage): void {
  const { emit } = session

  // Guarda o id da conversa do Claude Code, para retomá-la depois de fechar o app.
  if ('session_id' in message && message.session_id && message.session_id !== session.resumeId) {
    session.resumeId = message.session_id
    emit({ type: 'resume-id', sessionId, resumeId: message.session_id })
  }

  // Mensagens de subagentes ficam de fora: a conversa mostra só o agente principal.
  if ('parent_tool_use_id' in message && message.parent_tool_use_id) return

  switch (message.type) {
    case 'stream_event': {
      // O texto chega em pedaços; a chave junta os pedaços de um mesmo bloco.
      const event = message.event
      if (event.type === 'message_start') session.messageId = event.message.id
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        emit({
          type: 'text',
          sessionId,
          key: `${session.messageId}:${event.index}`,
          text: event.delta.text
        })
      }
      break
    }
    case 'system': {
      if (message.subtype === 'compact_boundary') emit({ type: 'compacted', sessionId })
      break
    }
    case 'rate_limit_event': {
      // Vem um pouco antes do erro e traz a hora em que o limite renova.
      const { status, resetsAt } = message.rate_limit_info
      session.limitResetsAt =
        status === 'rejected' && typeof resetsAt === 'number' ? resetsAt * 1000 : null
      break
    }
    case 'assistant': {
      // O texto já veio pelos pedaços acima; daqui saem os usos de ferramenta e erros.
      for (const block of message.message.content) {
        // A pergunta com opções já aparece como cartão; a linha da ferramenta repetiria.
        if (block.type === 'tool_use' && block.name !== 'AskUserQuestion') {
          const detail = describe(block.input as Record<string, unknown>, session.cwd)
          const mcp = mcpToolLabel(block.name, session.mcpTitles)
          emit({
            type: 'tool',
            sessionId,
            id: block.id,
            name: treeToolLabel(block.name) ?? mcp?.title ?? block.name,
            detail: mcp
              ? `${mcp.tool} · ${detail}`
              : (treeToolDetail(block.name, block.input) ?? detail)
          })
        }
      }
      if (message.error === 'rate_limit' && !session.interrupted) {
        const resetsAt = session.limitResetsAt ?? knownReset('claude')
        limitReached('claude', resetsAt)
        session.failureShown = true
        emit({ type: 'error', sessionId, message: limitText('claude', resetsAt, Date.now()), limit: { resetsAt } })
      } else if (message.error && !session.interrupted) {
        session.failureShown = true
        // O código às vezes é só "unknown"; o motivo de verdade vem escrito como resposta.
        const text = message.message.content
          .flatMap((block) => (block.type === 'text' ? [block.text] : []))
          .join('\n')
        emit({
          type: 'error',
          sessionId,
          message: agentErrorText('claude', { code: message.error, text })
        })
      }
      break
    }
    case 'result': {
      if (session.interrupted) {
        emit({ type: 'note', sessionId, message: 'Resposta interrompida.' })
      } else if (message.subtype !== 'success' && !session.failureShown) {
        // As linhas entre colchetes são diagnóstico do próprio Claude Code.
        const text = message.errors.filter((line) => !line.startsWith('[')).join('; ')
        emit({
          type: 'error',
          sessionId,
          message: agentErrorText('claude', { code: message.subtype, text })
        })
      }
      session.interrupted = false
      session.failureShown = false
      emit({ type: 'status', sessionId, status: 'idle' })
      break
    }
  }
}

async function consume(sessionId: string, session: Live): Promise<void> {
  try {
    for await (const message of session.query) {
      session.started = true
      session.setReady()
      translate(sessionId, session, message)
    }
    // O processo terminou sem ninguém pedir: avisa, senão a conversa fica muda.
    if (!session.stopped && session.started) {
      session.emit({ type: 'error', sessionId, message: agentErrorText('claude', { text: 'process exited' }) })
      session.emit({ type: 'status', sessionId, status: 'error' })
    }
  } catch (err) {
    const text = failureText(err)
    // Não chegou a iniciar: quem está enviando fica sabendo e a mensagem não se perde.
    session.setReady(new Error(text))
    if (session.stopped || !session.started) return
    session.emit({ type: 'error', sessionId, message: text })
    session.emit({ type: 'status', sessionId, status: 'error' })
  } finally {
    session.setReady(new Error('O programa do Claude fechou antes de receber a mensagem. Envie de novo.'))
    // Não iniciou: a sessão fica até o envio, que mostra o motivo (`ready`).
    if (session.started || session.stopped) live.delete(sessionId)
  }
}

function sessionOf(sessionId: string): Live {
  const session = live.get(sessionId)
  if (!session) throw new Error('Esta conversa com o Claude não está mais ativa.')
  return session
}

/** Uma conversa já aberta, para consultar a conta sem iniciar outro Claude Code. */
export function openClaudeQuery(): Query | null {
  return [...live.values()].find((s) => s.started && !s.stopped)?.query ?? null
}

export const claudeAdapter: AgentAdapter = {
  id: 'claude',

  async start(sessionId, cwd, rawEmit, resumeId, settings, agentTools, isOwnAttachment) {
    const emit = redacting(rawEmit, agentTools.mcp)
    // O SDK é um módulo ESM; o import dinâmico funciona a partir do processo principal.
    const { query } = await import('@anthropic-ai/claude-agent-sdk')

    const queue = new MessageQueue()
    const pending = new Map<string, (allow: boolean) => void>()
    const mcpTitles = new Map(agentTools.mcp.map((m) => [m.name, m.title]))

    // Chamado pelo Claude Code antes de qualquer ação que exige autorização
    // (editar arquivo, rodar comando). A decisão é sempre do usuário, na interface.
    const questions = new Map<string, (answers: QuestionAnswers | null) => void>()

    /**
     * AskUserQuestion: não é uma ação para autorizar, é uma pergunta para você. Vira um
     * cartão com opções na conversa (o bypass não responde por você). A resposta volta
     * ao Claude em `answers` (texto da pergunta → resposta; várias separadas por vírgula).
     */
    const askUser = (
      input: Record<string, unknown>,
      signal: AbortSignal
    ): Promise<PermissionResult> =>
      new Promise((resolve) => {
        const requestId = randomUUID()
        const raw = Array.isArray(input.questions) ? (input.questions as RawQuestion[]) : []
        const list: AgentQuestion[] = raw.map((q) => ({
          id: String(q.question ?? ''),
          header: String(q.header ?? ''),
          question: String(q.question ?? ''),
          options: (Array.isArray(q.options) ? q.options : []).map((o) => ({
            label: String(o?.label ?? ''),
            description: String(o?.description ?? '')
          })),
          multiSelect: q.multiSelect === true,
          // O Claude sempre aceita "Outra" (ele mesmo oferece essa saída).
          allowOther: true,
          secret: false
        }))
        const onAbort = (): void => {
          questions.delete(requestId)
          emit({ type: 'permission-cancelled', sessionId, requestId })
          resolve({ behavior: 'deny', message: 'A pergunta foi cancelada.' })
        }
        questions.set(requestId, (answers) => {
          questions.delete(requestId)
          signal.removeEventListener('abort', onAbort)
          emit({ type: 'status', sessionId, status: 'running' })
          if (!answers) {
            resolve({ behavior: 'deny', message: UNANSWERED })
            return
          }
          const text: Record<string, string> = {}
          for (const q of list) text[q.id] = (answers[q.id] ?? []).join(', ')
          resolve({ behavior: 'allow', updatedInput: { ...input, answers: text } })
        })
        signal.addEventListener('abort', onAbort, { once: true })
        emit({ type: 'question', sessionId, requestId, questions: list })
        emit({ type: 'status', sessionId, status: 'waiting' })
      })

    const canUseTool: CanUseTool = (toolName, input, options) =>
      toolName === 'AskUserQuestion'
        ? askUser(input, options.signal)
        : isOwnRead(toolName, input)
          ? Promise.resolve({ behavior: 'allow', updatedInput: input })
          : askPermission(toolName, input, options)

    /**
     * Ler um arquivo anexado nesta conversa não vira pedido. A pasta de anexos inteira nunca é
     * liberada (nada de additionalDirectories): ela guarda os de todos os projetos (S1).
     */
    const isOwnRead = (toolName: string, input: Record<string, unknown>): boolean =>
      toolName === 'Read' &&
      typeof input.file_path === 'string' &&
      isOwnAttachment?.(input.file_path) === true

    const askPermission = (
      toolName: string,
      input: Record<string, unknown>,
      options: Parameters<CanUseTool>[2]
    ): Promise<PermissionResult> =>
      new Promise((resolve) => {
        const requestId = randomUUID()
        const finish = (allow: boolean): void => {
          pending.delete(requestId)
          options.signal.removeEventListener('abort', onAbort)
          emit({ type: 'status', sessionId, status: 'running' })
          resolve(
            allow
              ? { behavior: 'allow', updatedInput: input }
              : { behavior: 'deny', message: 'O usuário negou esta ação.' }
          )
        }
        const onAbort = (): void => {
          pending.delete(requestId)
          emit({ type: 'permission-cancelled', sessionId, requestId })
          resolve({ behavior: 'deny', message: 'O pedido foi cancelado.' })
        }

        options.signal.addEventListener('abort', onAbort, { once: true })
        pending.set(requestId, finish)
        const mcp = mcpToolLabel(toolName, mcpTitles)
        emit({
          type: 'permission',
          sessionId,
          requestId,
          title: mcp
            ? `O Claude quer usar ${mcp.title} (${mcp.tool})`
            : (options.title ??
              REQUEST_TITLE[toolName] ??
              `O Claude quer usar ${options.displayName ?? toolName}`),
          detail: mcp
            ? clip(JSON.stringify(input, null, 2), 4000)
            : describeRequest(toolName, input, cwd)
        })
        emit({ type: 'status', sessionId, status: 'waiting' })
      })

    const mcp = mcpConfig(agentTools)

    let setReady: Live['setReady'] = () => undefined
    const ready = new Promise<void>((resolve, reject) => {
      setReady = (error) =>
        error ? reject(new Error(redact(error.message, agentTools.mcp))) : resolve()
    })
    // Sem ninguém enviando na hora, a falha não pode virar erro solto do processo.
    ready.catch(() => undefined)

    const session: Live = {
      ready,
      started: false,
      limitResetsAt: null,
      failureShown: false,
      setReady,
      queue,
      pending,
      questions,
      emit,
      cwd,
      messageId: '',
      resumeId: resumeId ?? null,
      interrupted: false,
      stopped: false,
      mcpTitles,
      query: query({
        prompt: queue,
        options: {
          cwd,
          canUseTool,
          // O Claude Code atualizado sozinho pelo app (engines.ts), ou o que veio com ele.
          pathToClaudeCodeExecutable: claudeExecutable(),
          // Retoma a conversa anterior (o Claude Code guarda o histórico em ~/.claude).
          resume: resumeId,
          // 'default' mantém as aprovações manuais: nada que altere o projeto roda
          // sem passar por canUseTool (salvo regras que você já liberou no Claude Code).
          permissionMode: 'default',
          includePartialMessages: true,
          // Dentro do The Tree só valem os MCPs cadastrados no The Tree (decisão do
          // dono): o modo estrito ignora os do Claude Code (~/.claude, .mcp.json,
          // plugins), e a variável desliga os conectores da conta claude.ai.
          strictMcpConfig: true,
          env: {
            ...process.env,
            ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
            // Um MCP local pelo npx leva até uns 35 s para iniciar (ver mcp/test.ts).
            MCP_TIMEOUT: String(LOCAL_START_TIMEOUT_MS)
          },
          mcpServers: mcp.servers,
          // Pela entrada do processo, não pela linha de comando: `env` e `headers` levam as
          // chaves que o dono cadastrou, e a linha de comando outros programas podem ler.
          // Um Claude Code antigo demais para isso falha ao iniciar, sem voltar atrás calado.
          mcpServersDelivery: 'initialize',
          ...(mcp.allowed.length > 0 ? { allowedTools: mcp.allowed } : {}),
          // Modelo e esforço escolhidos na conversa (ver shared/agents.ts).
          ...(settings.model ? { model: settings.model } : {}),
          ...(settings.effort ? { effort: settings.effort as EffortLevel } : {}),
          ...(agentTools.limited ? limitedOptions(cwd) : {})
        }
      })
    }

    live.set(sessionId, session)
    void consume(sessionId, session)
  },

  async send(sessionId, message, images: ImageInput[] = []) {
    const session = sessionOf(sessionId)
    // Com imagens, a mensagem vira blocos: as imagens (para o Claude ver) e o texto.
    const content =
      images.length === 0
        ? message
        : [
            ...(await Promise.all(
              images.map(async (image) => ({
                type: 'image' as const,
                source: {
                  type: 'base64' as const,
                  media_type: image.mime as 'image/png',
                  data: (await readFile(image.path)).toString('base64')
                }
              }))
            )),
            { type: 'text' as const, text: message }
          ]
    session.queue.push({
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null
    })
    session.emit({ type: 'status', sessionId, status: 'running' })
    try {
      await session.ready
    } catch (err) {
      live.delete(sessionId)
      throw err
    }
  },

  async configure(sessionId, settings: AgentSettings) {
    const { query } = sessionOf(sessionId)
    // O SDK troca os dois sem reiniciar o Claude Code; vale para a próxima mensagem.
    if (settings.model) await query.setModel(settings.model)
    if (settings.effort) {
      await query.applyFlagSettings({ effortLevel: settings.effort as EffortLevel })
    }
  },

  async answer(sessionId, requestId, answers) {
    const resolve = sessionOf(sessionId).questions.get(requestId)
    if (!resolve) throw new Error('Esta pergunta não está mais esperando resposta.')
    resolve(answers)
  },

  async respond(sessionId, requestId, allow) {
    const resolve = sessionOf(sessionId).pending.get(requestId)
    if (!resolve) throw new Error('Este pedido de autorização não está mais pendente.')
    resolve(allow)
  },

  async interrupt(sessionId) {
    const session = sessionOf(sessionId)
    session.interrupted = true
    await session.query.interrupt()
  },

  async stop(sessionId) {
    const session = live.get(sessionId)
    if (!session) return
    session.stopped = true
    session.queue.close()
    session.query.close()
    live.delete(sessionId)
  }
}
