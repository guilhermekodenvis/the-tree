// Adaptador do Codex (ChatGPT), via `codex app-server`.
// Usa o login do Codex já existente nesta máquina (~/.codex) e roda na pasta do projeto.
//
// Segurança: o Codex roda num sandbox somente leitura. Ele lê os arquivos livremente,
// mas qualquer escrita ou comando que precise de mais do que leitura vira um pedido
// de autorização na interface ('on-request'). Mesmo que o modelo não peça, o sandbox
// bloqueia a escrita.
import { agentErrorText } from '../../shared/agent-errors'
import type { AgentEvent, AgentQuestion, AgentSettings } from '../../shared/types'
import type { AgentAdapter, AgentTools, ImageInput } from './adapter'
import { connectCodex } from './codex-rpc'
import type {
  IncomingNotification as ServerNotification,
  IncomingRequest as ServerRequest,
  JsonRpcProcess,
  RequestId
} from './rpc'
import { clip, shortPath, treeToolDetail, treeToolLabel } from './describe'
import { OWNER_WAIT_MS, TOOL_SERVER_NAME } from '../tools/server'
import { limitText } from '../../shared/usage'
import { readCodexUsage, type CodexRequest } from '../usage/codex'
import { knownReset, limitReached, setUsage } from '../usage/state'
import { LOCAL_START_TIMEOUT_MS } from '../mcp/command'
import { redact, redacting } from '../mcp/redact'

type Emit = (event: AgentEvent) => void

const APPROVAL_POLICY = 'on-request'
const SANDBOX = 'read-only'

interface Live {
  rpc: JsonRpcProcess
  emit: Emit
  cwd: string
  threadId: string
  /** Turno em andamento, necessário para interromper. */
  turnId: string | null
  /**
   * Pedidos de autorização em aberto: id na interface → id do pedido no Codex e o
   * formato da resposta ('decision' para comandos e arquivos; 'elicitation' para o
   * uso de uma ferramenta de MCP).
   */
  pending: Map<string, { rpcId: RequestId; kind: 'decision' | 'elicitation' | 'input' }>
  /** Nome interno → nome na tela dos MCPs desta sessão. */
  mcpTitles: Map<string, string>
  /** Mensagens que já chegaram em pedaços (para não repetir o texto no final). */
  streamed: Set<string>
  /** Alterações de arquivo anunciadas, para mostrar no pedido de autorização. */
  changes: Map<string, string>
  /** Um erro deste turno já foi mostrado; evita mostrar o mesmo erro duas vezes. */
  turnFailedShown: boolean
  /** Aviso de limite a caminho (lê a conta antes): o fim da resposta espera por ele. */
  limitNotice: Promise<void> | null
  stopped: boolean
  /** Tira de um texto de erro os segredos dos MCPs desta sessão. */
  clean(text: string): string
  /** Modelo e esforço, enviados em cada turno (o Codex aceita trocar a cada mensagem). */
  settings: AgentSettings
}

/** Quanto o aviso de limite espera pela leitura da conta. */
const LIMIT_READ_MS = 10_000

const live = new Map<string, Live>()

/** Pergunta do request_user_input como o Codex manda. */
interface CodexQuestion {
  id?: unknown
  header?: unknown
  question?: unknown
  isOther?: boolean
  isSecret?: boolean
  options?: { label?: unknown; description?: unknown }[] | null
}

interface CodexItem {
  type: string
  id: string
  text?: string
  command?: string
  status?: string
  commandActions?: { type: string; path?: string | null; query?: string | null }[]
  changes?: { path: string; kind: { type: string }; diff: string }[]
  server?: string
  tool?: string
  /** Argumentos da ferramenta de MCP (ex.: { url } do navegador com login). */
  arguments?: unknown
  query?: string
}

/** O endereço que uma ferramenta de MCP recebeu, para a linha da conversa mostrar. */
function urlOf(args: unknown): string {
  const url = args && typeof args === 'object' ? (args as { url?: unknown }).url : undefined
  return typeof url === 'string' && url ? ` · ${url}` : ''
}

/** Tira o "powershell.exe -Command" do começo, para mostrar só o comando em si. */
export function simplifyCommand(command: string): string {
  const match = command.match(
    /^"?[^"]*?(?:powershell|pwsh|cmd)(?:\.exe)?"?\s+(?:-Command|\/c)\s+([\s\S]*)$/i
  )
  if (!match) return command
  const inner = match[1].trim()
  const quoted = inner.match(/^(["'])([\s\S]*)\1$/)
  return quoted ? quoted[2] : inner
}

const STATUS_SUFFIX: Record<string, string> = {
  failed: ' (falhou)',
  declined: ' (negado)'
}

/** Linha que aparece na conversa para cada ação do Codex. */
function describeItem(
  item: CodexItem,
  cwd: string,
  mcpTitles: Map<string, string>
): { name: string; detail: string } | null {
  const suffix = STATUS_SUFFIX[item.status ?? ''] ?? ''
  switch (item.type) {
    case 'commandExecution': {
      const action = item.commandActions?.length === 1 ? item.commandActions[0] : null
      if (action?.type === 'read' && action.path) {
        return { name: 'Ler', detail: shortPath(action.path, cwd) + suffix }
      }
      if (action?.type === 'listFiles') {
        return {
          name: 'Listar',
          detail: (action.path ? shortPath(action.path, cwd) : '.') + suffix
        }
      }
      if (action?.type === 'search') {
        return { name: 'Buscar', detail: (action.query ?? '') + suffix }
      }
      return { name: 'Comando', detail: simplifyCommand(item.command ?? '') + suffix }
    }
    case 'fileChange':
      return {
        name: 'Alterar',
        detail: (item.changes ?? []).map((c) => shortPath(c.path, cwd)).join(', ') + suffix
      }
    case 'mcpToolCall':
      if (item.server === TOOL_SERVER_NAME) {
        const tool = item.tool ?? ''
        return {
          name: treeToolLabel(tool) ?? 'The Tree',
          detail: treeToolDetail(tool, item.arguments) ?? tool + suffix
        }
      }
      return {
        name: (item.server && mcpTitles.get(item.server)) ?? item.server ?? 'MCP',
        detail: (item.tool ?? '') + urlOf(item.arguments) + suffix
      }
    case 'webSearch':
      return { name: 'Pesquisa', detail: item.query ?? '' }
    default:
      return null
  }
}

/** Texto do pedido de autorização de alteração de arquivos: caminhos e o que muda. */
function describeChanges(item: CodexItem, cwd: string): string {
  const verbs: Record<string, string> = { add: 'Criar', delete: 'Apagar', update: 'Alterar' }
  const parts = (item.changes ?? []).map(
    (change) =>
      `${verbs[change.kind.type] ?? 'Alterar'}: ${shortPath(change.path, cwd)}\n${change.diff}`
  )
  return clip(parts.join('\n\n'), 4000)
}

function askPermission(
  sessionId: string,
  session: Live,
  request: ServerRequest,
  title: string,
  detail: string,
  kind: 'decision' | 'elicitation' = 'decision'
): void {
  const requestId = String(request.id)
  session.pending.set(requestId, { rpcId: request.id, kind })
  session.emit({ type: 'permission', sessionId, requestId, title, detail })
  session.emit({ type: 'status', sessionId, status: 'waiting' })
}

function handleRequest(sessionId: string, session: Live, request: ServerRequest): void {
  const params = request.params
  const reason = typeof params.reason === 'string' && params.reason ? `${params.reason}\n\n` : ''

  switch (request.method) {
    case 'item/commandExecution/requestApproval': {
      const command = simplifyCommand(String(params.command ?? ''))
      askPermission(
        sessionId,
        session,
        request,
        'O ChatGPT quer rodar um comando',
        clip(reason + command, 4000)
      )
      return
    }
    case 'item/fileChange/requestApproval': {
      const changes =
        session.changes.get(String(params.itemId)) ?? 'Alteração de arquivos no projeto.'
      askPermission(
        sessionId,
        session,
        request,
        'O ChatGPT quer alterar arquivos',
        clip(reason + changes, 4000)
      )
      return
    }
    case 'item/tool/requestUserInput': {
      // Pergunta com opções para você (request_user_input): vira um cartão na conversa.
      const raw = Array.isArray(params.questions) ? (params.questions as CodexQuestion[]) : []
      const questions: AgentQuestion[] = raw.map((q) => ({
        id: String(q.id ?? ''),
        header: String(q.header ?? ''),
        question: String(q.question ?? ''),
        options: (q.options ?? []).map((o) => ({
          label: String(o.label ?? ''),
          description: String(o.description ?? '')
        })),
        multiSelect: false,
        // Sem opções, a única saída é escrever a resposta.
        allowOther: q.isOther === true || !q.options?.length,
        secret: q.isSecret === true
      }))
      const requestId = String(request.id)
      session.pending.set(requestId, { rpcId: request.id, kind: 'input' })
      session.emit({ type: 'question', sessionId, requestId, questions })
      session.emit({ type: 'status', sessionId, status: 'waiting' })
      return
    }
    case 'mcpServer/elicitation/request': {
      // Com "Pedir autorização a cada uso", o Codex pergunta antes de cada ferramenta
      // de MCP por aqui (um formulário vazio marcado como mcp_tool_call).
      const meta = (params._meta ?? {}) as {
        codex_approval_kind?: string
        tool_name?: string
        tool_title?: string
        tool_params?: unknown
      }
      if (meta.codex_approval_kind === 'mcp_tool_call') {
        const server = String(params.serverName ?? '')
        const title = session.mcpTitles.get(server) ?? server
        const tool = meta.tool_title || meta.tool_name || 'uma ferramenta'
        askPermission(
          sessionId,
          session,
          request,
          `O ChatGPT quer usar ${title} (${tool})`,
          clip(JSON.stringify(meta.tool_params ?? {}, null, 2), 4000),
          'elicitation'
        )
        return
      }
      // Perguntas do próprio MCP (formulários, links de login): o The Tree ainda não
      // sabe mostrar; recusa, para o Codex não ficar esperando.
      session.rpc.respond(request.id, { action: 'decline', content: null, _meta: null })
      session.emit({
        type: 'note',
        sessionId,
        message: 'Um MCP pediu informações que o The Tree ainda não sabe mostrar; o pedido foi recusado.'
      })
      return
    }
    default:
      // Pedidos que o The Tree ainda não sabe mostrar (perguntas, permissões extras...):
      // recusa, para o Codex não ficar esperando para sempre.
      session.rpc.reject(request.id, 'Não suportado pelo The Tree.')
      session.emit({
        type: 'note',
        sessionId,
        message: `O ChatGPT fez um pedido que o The Tree ainda não suporta (${request.method}); foi recusado.`
      })
  }
}

interface TurnFailure {
  message?: string
  codexErrorInfo?: unknown
}

/**
 * Limite de uso da conta: o aviso diz quando ele renova, em português, no lugar do texto
 * original do Codex. O erro não traz a hora; ela vem de uma leitura da conta.
 */
async function showLimit(sessionId: string, session: Live): Promise<void> {
  try {
    // Com prazo: o fim da resposta espera por este aviso e não pode ficar preso nele.
    const windows = await Promise.race([
      readCodexUsage((method, params) => session.rpc.request(method, params)),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), LIMIT_READ_MS))
    ])
    if (windows) setUsage('codex', windows)
  } catch {
    // Sem a leitura, o aviso sai sem a hora (ou com a que já se sabia).
  }
  const resetsAt = knownReset('codex')
  limitReached('codex', resetsAt)
  session.emit({
    type: 'error',
    sessionId,
    message: limitText('codex', resetsAt, Date.now()),
    limit: { resetsAt }
  })
}

/** O erro do Codex em português (o código pode vir com o número da resposta do serviço). */
function failureText(error: TurnFailure | null | undefined): string {
  const info = error?.codexErrorInfo
  const [code, extra] =
    typeof info === 'string' ? [info, null] : info ? (Object.entries(info)[0] ?? []) : []
  const status = (extra as { httpStatusCode?: number | null } | null | undefined)?.httpStatusCode
  return agentErrorText('codex', { code, status, text: error?.message })
}

function handleNotification(sessionId: string, session: Live, note: ServerNotification): void {
  const { emit, cwd } = session
  const idle = (): void => emit({ type: 'status', sessionId, status: 'idle' })
  const params = note.params

  switch (note.method) {
    case 'turn/started': {
      session.turnId = (params.turn as { id: string }).id
      session.turnFailedShown = false
      emit({ type: 'status', sessionId, status: 'running' })
      return
    }
    case 'item/agentMessage/delta': {
      const itemId = String(params.itemId)
      session.streamed.add(itemId)
      emit({ type: 'text', sessionId, key: itemId, text: String(params.delta ?? '') })
      return
    }
    case 'item/started':
    case 'item/completed': {
      const item = params.item as CodexItem
      if (item.type === 'contextCompaction') {
        if (note.method === 'item/completed') emit({ type: 'compacted', sessionId })
        return
      }
      if (item.type === 'agentMessage') {
        // Mensagem que veio inteira, sem pedaços: mostra de uma vez ao terminar.
        if (note.method === 'item/completed' && !session.streamed.has(item.id) && item.text) {
          emit({ type: 'text', sessionId, key: item.id, text: item.text })
        }
        return
      }
      if (item.type === 'fileChange' && item.changes) {
        session.changes.set(item.id, describeChanges(item, cwd))
      }
      const line = describeItem(item, cwd, session.mcpTitles)
      if (line) emit({ type: 'tool', sessionId, id: item.id, ...line })
      return
    }
    case 'thread/compacted':
      emit({ type: 'compacted', sessionId })
      return
    case 'serverRequest/resolved': {
      // O pedido deixou de valer sem resposta nossa (ex.: o turno foi interrompido).
      const requestId = String(params.requestId)
      if (session.pending.delete(requestId)) {
        emit({ type: 'permission-cancelled', sessionId, requestId })
      }
      return
    }
    case 'error': {
      if (params.willRetry) return
      const error = params.error as TurnFailure | undefined
      session.turnFailedShown = true
      if (error?.codexErrorInfo === 'usageLimitExceeded') {
        session.limitNotice = showLimit(sessionId, session)
        return
      }
      emit({ type: 'error', sessionId, message: failureText(error) })
      return
    }
    case 'turn/completed': {
      const turn = params.turn as { status: string; error: TurnFailure | null }
      if (turn.status === 'interrupted') {
        emit({ type: 'note', sessionId, message: 'Resposta interrompida.' })
      } else if (turn.status === 'failed' && !session.turnFailedShown) {
        if (turn.error?.codexErrorInfo === 'usageLimitExceeded') {
          session.limitNotice = showLimit(sessionId, session)
        } else {
          emit({ type: 'error', sessionId, message: failureText(turn.error) })
        }
      }
      session.turnId = null
      // O aviso de limite espera uma leitura da conta: o fim da resposta vem depois dele.
      const notice = session.limitNotice
      session.limitNotice = null
      if (notice) void notice.then(idle)
      else idle()
      return
    }
  }
}

function sessionOf(sessionId: string): Live {
  const session = live.get(sessionId)
  if (!session) throw new Error('Esta conversa com o ChatGPT não está mais ativa.')
  return session
}

/** Quanto esperar os MCPs iniciarem antes da primeira mensagem (o npx é lento). */
const MCP_STARTUP_WAIT_MS = LOCAL_START_TIMEOUT_MS

/**
 * Configuração da conversa (o `config` do thread/start, que se soma ao
 * ~/.codex/config.toml do computador).
 *
 * Dentro do The Tree só valem os MCPs cadastrados no The Tree (decisão do dono).
 * Somar não basta para tirar o que o Codex já tem, então: os apps (conectores da
 * conta ChatGPT) e os plugins são desligados, e cada MCP do ~/.codex (lido pelo
 * próprio Codex, com as camadas do projeto) é desligado pelo nome. O login do
 * ChatGPT continua o de sempre, em ~/.codex.
 */
async function mcpConfig(
  rpc: JsonRpcProcess,
  cwd: string,
  tools: AgentTools
): Promise<{ config: Record<string, unknown>; waitFor: string[]; skipped: string[] }> {
  const config: Record<string, unknown> = { 'features.apps': false, 'features.plugins': false }
  const ours = new Set(tools.mcp.map((m) => m.name))
  if (tools.treeUrl) ours.add(TOOL_SERVER_NAME)

  const read = await rpc.request<{ config?: { mcp_servers?: Record<string, unknown> | null } }>(
    'config/read',
    { cwd }
  )
  for (const name of Object.keys(read.config?.mcp_servers ?? {})) {
    // (Um nome com ponto não cabe na chave "mcp_servers.<nome>.enabled".)
    if (!ours.has(name) && !name.includes('.')) config[`mcp_servers.${name}.enabled`] = false
  }

  const waitFor: string[] = []
  const skipped: string[] = []
  for (const mcp of tools.mcp) {
    const key = `mcp_servers.${mcp.name}`
    if (mcp.kind === 'local') {
      config[`${key}.command`] = mcp.command
      config[`${key}.args`] = mcp.args
      if (Object.keys(mcp.env).length > 0) config[`${key}.env`] = mcp.env
      // O padrão do Codex (10 s) não dá para um npx, que leva até uns 35 s.
      config[`${key}.startup_timeout_sec`] = LOCAL_START_TIMEOUT_MS / 1000
    } else if (mcp.transport === 'http') {
      config[`${key}.url`] = mcp.url
      if (Object.keys(mcp.headers).length > 0) config[`${key}.http_headers`] = mcp.headers
    } else {
      skipped.push(mcp.title)
      continue
    }
    // "prompt": o Codex pede autorização a cada uso; "approve": usa sem perguntar.
    config[`${key}.default_tools_approval_mode`] = mcp.approval === 'allow' ? 'approve' : 'prompt'
    // Os locais são os que demoram (iniciam um programa, às vezes baixam um pacote).
    if (mcp.kind === 'local') waitFor.push(mcp.name)
  }

  // Ferramentas dos conectores ligados e liberados no projeto (Google Maps,
  // Navegador), aprovadas sem perguntar: o usuário já escolheu ligá-las.
  if (tools.treeUrl) {
    config[`mcp_servers.${TOOL_SERVER_NAME}.url`] = tools.treeUrl
    config[`mcp_servers.${TOOL_SERVER_NAME}.default_tools_approval_mode`] = 'approve'
    config[`mcp_servers.${TOOL_SERVER_NAME}.tool_timeout_sec`] = OWNER_WAIT_MS / 1000
  }
  return { config, waitFor, skipped }
}

/** Espera os MCPs saírem de "iniciando" (prontos ou com falha), até MCP_STARTUP_WAIT_MS. */
function waitForMcp(
  names: string[],
  startup: Map<string, { status: string }>,
  onChange: (listener: () => void) => void
): Promise<void> {
  const settled = (): boolean =>
    names.every((name) => {
      const status = startup.get(name)?.status
      return status !== undefined && status !== 'starting'
    })
  if (names.length === 0 || settled()) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, MCP_STARTUP_WAIT_MS)
    onChange(() => {
      if (!settled()) return
      clearTimeout(timer)
      resolve()
    })
  })
}

/** Uma conversa já aberta, para consultar a conta sem iniciar outro Codex. */
export function openCodexRequest(): CodexRequest | null {
  const open = [...live.values()].find((s) => !s.stopped)
  return open ? (method, params) => open.rpc.request(method, params) : null
}

export const codexAdapter: AgentAdapter = {
  id: 'codex',

  async start(sessionId, cwd, rawEmit, resumeId, settings, agentTools) {
    // O sandbox do Codex deixa ler o disco inteiro por comandos, sem pedir.
    if (agentTools.limited) throw new Error('O ChatGPT não roda em execuções com texto de fora.')
    // O Codex repete o erro do MCP como veio, às vezes com a chave dentro.
    const emit = redacting(rawEmit, agentTools.mcp)
    const clean = (text: string): string => redact(text, agentTools.mcp)
    // A sessão só existe depois do aperto de mão; avisos que chegarem antes esperam na fila.
    let session: Live | null = null
    const early: (() => void)[] = []
    // Como cada MCP está iniciando (ver waitForMcp).
    const startup = new Map<string, { status: string; error: string | null }>()
    let startupChanged: () => void = () => undefined

    const rpc = connectCodex(cwd, {
      onRequest: (request) => {
        const run = (): void => {
          if (session) handleRequest(sessionId, session, request)
        }
        if (session) run()
        else early.push(run)
      },
      onNotification: (note) => {
        if (note.method === 'mcpServer/startupStatus/updated') {
          const p = note.params as { name?: string; status?: string; error?: string | null }
          if (p.name) startup.set(p.name, { status: String(p.status), error: p.error ?? null })
          startupChanged()
        }
        const run = (): void => {
          if (session) handleNotification(sessionId, session, note)
        }
        if (session) run()
        else early.push(run)
      },
      onExit: (expected, detail) => {
        live.delete(sessionId)
        if (expected || session?.stopped || !session) return
        console.error('O Codex parou:', clean(detail))
        emit({ type: 'error', sessionId, message: agentErrorText('codex', { text: detail }) })
        emit({ type: 'status', sessionId, status: 'error' })
      }
    })

    try {
      await rpc.request('initialize', {
        clientInfo: { name: 'the-tree', title: 'The Tree', version: '0.0.1' },
        capabilities: null
      })
      rpc.notify('initialized')

      const { config, waitFor, skipped } = await mcpConfig(rpc, cwd, agentTools)
      for (const title of skipped) {
        emit({
          type: 'note',
          sessionId,
          message: `O ChatGPT não aceita MCPs do tipo SSE: ${title} ficou de fora desta conversa.`
        })
      }
      const options = { cwd, approvalPolicy: APPROVAL_POLICY, sandbox: SANDBOX, config }
      const result = resumeId
        ? await rpc.request<{ thread: { id: string } }>('thread/resume', {
            threadId: resumeId,
            ...options,
            excludeTurns: true
          })
        : await rpc.request<{ thread: { id: string } }>('thread/start', options)

      session = {
        rpc,
        emit,
        cwd,
        threadId: result.thread.id,
        turnId: null,
        pending: new Map(),
        streamed: new Set(),
        changes: new Map(),
        turnFailedShown: false,
        limitNotice: null,
        stopped: false,
        clean,
        settings,
        mcpTitles: new Map(agentTools.mcp.map((m) => [m.name, m.title]))
      }
      live.set(sessionId, session)
      emit({ type: 'resume-id', sessionId, resumeId: result.thread.id })
      for (const run of early) run()

      // O Codex monta a lista de ferramentas de cada mensagem com os MCPs que já
      // terminaram de iniciar: sem esperar, a primeira mensagem não veria um MCP lento
      // (um npx baixando o pacote, por exemplo).
      await waitForMcp(waitFor, startup, (listener) => (startupChanged = listener))
      for (const name of waitFor) {
        const state = startup.get(name)
        if (state?.status === 'failed') {
          emit({
            type: 'note',
            sessionId,
            message: `O MCP ${session.mcpTitles.get(name) ?? name} não iniciou${state.error ? `: ${state.error}` : '.'} Use "Testar" em Conectores para ver o motivo.`
          })
        }
      }
    } catch (err) {
      rpc.close()
      const text = err instanceof Error ? err.message : String(err)
      throw new Error(clean(agentErrorText('codex', { text })))
    }
  },

  async send(sessionId, message, images: ImageInput[] = []) {
    const session = sessionOf(sessionId)
    session.emit({ type: 'status', sessionId, status: 'running' })
    const turn = session.rpc.request<{ turn: { id: string } }>('turn/start', {
      threadId: session.threadId,
      // Imagens vão pelo caminho da cópia guardada; o Codex lê o arquivo.
      input: [
        { type: 'text', text: message, text_elements: [] },
        ...images.map((image) => ({ type: 'localImage', path: image.path }))
      ],
      ...(session.settings.model ? { model: session.settings.model } : {}),
      ...(session.settings.effort ? { effort: session.settings.effort } : {})
    })
    const result = await turn.catch((err: Error) => {
      throw new Error(session.clean(agentErrorText('codex', { text: err.message })))
    })
    session.turnId = result.turn.id
  },

  async configure(sessionId, settings) {
    sessionOf(sessionId).settings = settings
  },

  async answer(sessionId, requestId, answers) {
    const session = sessionOf(sessionId)
    const pending = session.pending.get(requestId)
    if (pending?.kind !== 'input') throw new Error('Esta pergunta não está mais esperando resposta.')
    session.pending.delete(requestId)
    // Fechada sem resposta: respostas vazias (o Codex segue sozinho).
    const out: Record<string, { answers: string[] }> = {}
    for (const [id, list] of Object.entries(answers ?? {})) out[id] = { answers: list }
    session.rpc.respond(pending.rpcId, { answers: out })
    session.emit({ type: 'status', sessionId, status: 'running' })
  },

  async respond(sessionId, requestId, allow) {
    const session = sessionOf(sessionId)
    const pending = session.pending.get(requestId)
    if (pending === undefined) throw new Error('Este pedido de autorização não está mais pendente.')
    session.pending.delete(requestId)
    session.rpc.respond(
      pending.rpcId,
      pending.kind === 'elicitation'
        ? { action: allow ? 'accept' : 'decline', content: allow ? {} : null, _meta: null }
        : { decision: allow ? 'accept' : 'decline' }
    )
    session.emit({ type: 'status', sessionId, status: 'running' })
  },

  async interrupt(sessionId) {
    const session = sessionOf(sessionId)
    if (!session.turnId) return
    await session.rpc.request('turn/interrupt', {
      threadId: session.threadId,
      turnId: session.turnId
    })
  },

  async stop(sessionId) {
    const session = live.get(sessionId)
    if (!session) return
    session.stopped = true
    live.delete(sessionId)
    session.rpc.close()
  }
}
