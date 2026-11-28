// Adaptador do Gemini CLI, via ACP (Agent Client Protocol), o protocolo aberto
// usado por editores como o Zed. O Gemini CLI vem instalado com o app
// (@google/gemini-cli) e roda na pasta do projeto.
//
// Segurança: o Gemini roda no modo de aprovação padrão. Ele lê os arquivos
// livremente, e cada edição ou comando vira um pedido de autorização na interface.
//
// Login: o Google deixou de aceitar o Gemini CLI com conta Google pessoal, então o
// acesso é por chave de API do Google AI Studio. A chave fica criptografada pelo app
// (ver secrets.ts) e é entregue ao Gemini a cada início de conversa.
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import type {
  InitializeResponse,
  McpServer,
  NewSessionResponse,
  PermissionOption,
  PromptResponse,
  RequestPermissionRequest,
  SessionNotification,
  ToolCallContent,
  ToolKind
} from '@agentclientprotocol/sdk'
import type { AgentEvent } from '../../shared/types'
import { getSecret } from '../secrets'
import { findCommand } from '../mcp/command'
import type { AgentAdapter, AgentTools, ImageInput } from './adapter'
import { clip, shortPath } from './describe'
import {
  JsonRpcProcess,
  type IncomingNotification,
  type IncomingRequest,
  type RequestId
} from './rpc'

type Emit = (event: AgentEvent) => void

const API_KEY_LOGIN = 'gemini-api-key'

/**
 * Modelo fixo. No modo "auto" o Gemini CLI alterna entre Pro e Flash, mas os
 * modelos Pro não têm cota no nível gratuito da chave de API (limite 0).
 */
const GEMINI_MODEL = 'gemini-3.8-flash'

/** Como o Google responde a uma chave inválida ("API key not valid", motivo API_KEY_INVALID). */
const BAD_KEY = /API key not valid|API_KEY_INVALID/i
const BAD_KEY_HELP =
  'A chave do Gemini foi recusada pelo Google. Confira se ela está ativa no Google AI Studio. Para trocar, use "Nova conversa" no topo e depois "Trocar ou remover a chave" no cartão do Gemini.'

/**
 * Os erros do Google chegam como JSON dentro de JSON. Pega a mensagem mais interna,
 * que é a que explica o problema.
 */
function innermostMessage(text: string): string {
  let message = text
  for (let depth = 0; depth < 5; depth++) {
    let parsed: { error?: { message?: unknown }; message?: unknown }
    try {
      parsed = JSON.parse(message)
    } catch {
      break // não é JSON: é a própria mensagem
    }
    const inner = parsed?.error?.message ?? parsed?.message
    if (typeof inner !== 'string') break
    message = inner
  }
  return message.trim()
}

/** Como o Google responde quando a cota acaba (RESOURCE_EXHAUSTED, erro 429). */
const QUOTA = /RESOURCE_EXHAUSTED|exceeded your current quota/i

function quotaHelp(message: string): string {
  // "Please retry in 19h39m35.78s" vira "19h39m".
  const wait = message.match(/retry in ((?:\d+h)?(?:\d+m)?)/i)?.[1]
  const when = wait ? ` Tente de novo em cerca de ${wait}.` : ' Tente de novo mais tarde.'
  return `Você atingiu o limite de uso gratuito do Gemini (${GEMINI_MODEL}).${when} Para usar mais, ative o faturamento no Google AI Studio.`
}

function friendly(message: string): string {
  if (BAD_KEY.test(message)) return BAD_KEY_HELP
  const inner = innermostMessage(message)
  return QUOTA.test(message) ? quotaHelp(inner) : inner
}

interface Live {
  rpc: JsonRpcProcess
  emit: Emit
  cwd: string
  acpSessionId: string
  /** Pedidos de autorização em aberto: id na interface → pedido no Gemini e opções. */
  pending: Map<string, { rpcId: RequestId; options: PermissionOption[] }>
  /** Bloco de texto atual; muda quando o Gemini usa uma ferramenta no meio da resposta. */
  textKey: string | null
  /** Linhas de ferramenta já mostradas, para atualizar quando terminam. */
  tools: Map<string, { name: string; detail: string }>
  /** Enquanto retoma uma conversa, o Gemini repete o histórico; isso não vai para a tela. */
  replaying: boolean
  /** O Gemini aceita imagens no pedido (sem isso, só o caminho vai no texto). */
  acceptsImages: boolean
  interrupted: boolean
  stopped: boolean
}

const live = new Map<string, Live>()

const KIND_NAME: Partial<Record<ToolKind, string>> = {
  read: 'Ler',
  edit: 'Editar',
  delete: 'Apagar',
  move: 'Mover',
  search: 'Buscar',
  execute: 'Comando',
  fetch: 'Web',
  think: 'Pensar'
}

const REQUEST_TITLE: Partial<Record<ToolKind, string>> = {
  edit: 'O Gemini quer editar um arquivo',
  delete: 'O Gemini quer apagar um arquivo',
  move: 'O Gemini quer mover um arquivo',
  execute: 'O Gemini quer rodar um comando',
  fetch: 'O Gemini quer acessar a web'
}

/** Acha o Gemini CLI instalado junto com o app. */
function locateGemini(): string {
  const pkg = createRequire(__filename).resolve('@google/gemini-cli/package.json')
  return join(dirname(pkg), 'bundle', 'gemini.js')
}

/** Inicia o Gemini CLI usando o próprio Node embutido no Electron. */
function spawnGemini(
  cwd: string,
  handlers: ConstructorParameters<typeof JsonRpcProcess>[1]
): JsonRpcProcess {
  return new JsonRpcProcess(
    {
      name: 'Gemini',
      command: process.execPath,
      args: [locateGemini(), '--acp', '--model', GEMINI_MODEL],
      cwd,
      // Faz o executável do Electron se comportar como Node puro.
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      jsonrpc: true
    },
    handlers
  )
}

/** Texto do pedido de autorização: o que a ferramenta vai fazer, com o conteúdo alterado. */
function describeRequest(request: RequestPermissionRequest, cwd: string): string {
  const call = request.toolCall
  const parts: string[] = []
  if (call.title) parts.push(call.title)
  for (const content of (call.content ?? []) as ToolCallContent[]) {
    if (content.type === 'diff') {
      const path = shortPath(content.path, cwd)
      parts.push(
        content.oldText
          ? `${path}\n\nTrocar:\n${content.oldText}\n\nPor:\n${content.newText}`
          : `${path}\n\n${content.newText}`
      )
    } else if (content.type === 'content' && content.content.type === 'text') {
      parts.push(content.content.text)
    }
  }
  if (parts.length === 0 && call.rawInput) parts.push(JSON.stringify(call.rawInput, null, 2))
  return clip(parts.join('\n\n'), 4000)
}

function toolLine(
  kind: ToolKind | null | undefined,
  title: string,
  locations: { path: string }[] | null | undefined,
  cwd: string
) {
  const name = (kind && KIND_NAME[kind]) || 'Ferramenta'
  const path = locations?.[0]?.path
  return { name, detail: path && kind !== 'execute' ? shortPath(path, cwd) : title }
}

function handleUpdate(sessionId: string, session: Live, notification: SessionNotification): void {
  if (session.replaying) return
  const { emit, cwd } = session
  const update = notification.update

  switch (update.sessionUpdate) {
    case 'agent_message_chunk': {
      if (update.content.type !== 'text') return
      session.textKey ??= randomUUID()
      emit({ type: 'text', sessionId, key: session.textKey, text: update.content.text })
      return
    }
    case 'tool_call': {
      // Depois de uma ferramenta, o texto seguinte vira um bloco novo.
      session.textKey = null
      const line = toolLine(update.kind, update.title, update.locations, cwd)
      session.tools.set(update.toolCallId, line)
      emit({ type: 'tool', sessionId, id: update.toolCallId, ...line })
      return
    }
    case 'tool_call_update': {
      const line = session.tools.get(update.toolCallId)
      if (line && update.status === 'failed') {
        emit({
          type: 'tool',
          sessionId,
          id: update.toolCallId,
          name: line.name,
          detail: `${line.detail} (falhou)`
        })
      }
      return
    }
  }
}

function handleRequest(sessionId: string, session: Live, request: IncomingRequest): void {
  if (request.method !== 'session/request_permission') {
    // O app não oferece leitura de arquivo, terminal nem formulários ao Gemini:
    // ele faz isso sozinho. Qualquer outro pedido é recusado para não travar.
    session.rpc.reject(request.id, 'Não suportado pelo The Tree.')
    return
  }
  const params = request.params as unknown as RequestPermissionRequest
  const requestId = String(request.id)
  session.pending.set(requestId, { rpcId: request.id, options: params.options })
  session.emit({
    type: 'permission',
    sessionId,
    requestId,
    title:
      (params.toolCall.kind && REQUEST_TITLE[params.toolCall.kind]) ||
      'O Gemini quer usar uma ferramenta',
    detail: describeRequest(params, session.cwd)
  })
  session.emit({ type: 'status', sessionId, status: 'waiting' })
}

/** Escolhe a opção de "permitir só desta vez" ou "negar só desta vez". */
function pickOption(options: PermissionOption[], allow: boolean): string | null {
  const preferred = allow ? ['allow_once', 'allow_always'] : ['reject_once', 'reject_always']
  for (const kind of preferred) {
    const option = options.find((o) => o.kind === kind)
    if (option) return option.optionId
  }
  return null
}

function cancelPending(sessionId: string, session: Live): void {
  for (const [requestId, { rpcId }] of session.pending) {
    session.rpc.respond(rpcId, { outcome: { outcome: 'cancelled' } })
    session.emit({ type: 'permission-cancelled', sessionId, requestId })
  }
  session.pending.clear()
}

function sessionOf(sessionId: string): Live {
  const session = live.get(sessionId)
  if (!session) throw new Error('Esta conversa com o Gemini não está mais ativa.')
  return session
}

/**
 * MCPs cadastrados e liberados no projeto, no formato do ACP. Locais sempre; remotos
 * só se o Gemini disser que aceita o tipo (mcpCapabilities). O ACP pede o caminho
 * completo do comando, então "npx" vira o caminho dele no PATH. O Gemini não recebe o
 * servidor de ferramentas do The Tree (Google Maps, Navegador).
 *
 * Não testado de ponta a ponta: o Gemini ainda está pendente no app.
 */
function mcpServers(
  tools: AgentTools,
  init: InitializeResponse
): { servers: McpServer[]; skipped: string[] } {
  const caps = init.agentCapabilities?.mcpCapabilities
  const servers: McpServer[] = []
  const skipped: string[] = []
  const pairs = (values: Record<string, string>) =>
    Object.entries(values).map(([name, value]) => ({ name, value }))
  for (const mcp of tools.mcp) {
    if (mcp.kind === 'local') {
      servers.push({
        name: mcp.name,
        command: findCommand(mcp.command) ?? mcp.command,
        args: mcp.args,
        env: pairs(mcp.env)
      })
    } else if (mcp.transport === 'http' ? caps?.http : caps?.sse) {
      servers.push({ type: mcp.transport, name: mcp.name, url: mcp.url, headers: pairs(mcp.headers) })
    } else {
      skipped.push(mcp.title)
    }
  }
  return { servers, skipped }
}

export const geminiAdapter: AgentAdapter = {
  id: 'gemini',

  async start(sessionId, cwd, emit, resumeId, _settings, agentTools) {
    const apiKey = await getSecret('gemini-api-key')
    if (!apiKey) {
      throw new Error('Falta a chave de API do Gemini. Use "Configurar chave" no cartão do Gemini.')
    }

    let session: Live | null = null

    const rpc = spawnGemini(cwd, {
      onRequest: (request) => {
        if (session) handleRequest(sessionId, session, request)
        else rpc.reject(request.id, 'Sessão ainda não iniciada.')
      },
      onNotification: (note: IncomingNotification) => {
        if (session && note.method === 'session/update') {
          handleUpdate(sessionId, session, note.params as unknown as SessionNotification)
        }
      },
      onExit: (expected, detail) => {
        live.delete(sessionId)
        if (expected || session?.stopped || !session) return
        emit({ type: 'error', sessionId, message: detail })
        emit({ type: 'status', sessionId, status: 'error' })
      }
    })

    try {
      const init = await rpc.request<InitializeResponse>('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'the-tree', title: 'The Tree', version: '0.0.1' }
      })
      if (!init.authMethods?.some((m) => m.id === API_KEY_LOGIN)) {
        throw new Error('esta versão do Gemini CLI não aceita login por chave de API.')
      }
      // Entra com a chave. Isso também substitui um login anterior com conta Google.
      await rpc.request('authenticate', { methodId: API_KEY_LOGIN, _meta: { 'api-key': apiKey } })

      const mcp = mcpServers(agentTools, init)
      for (const title of mcp.skipped) {
        emit({
          type: 'note',
          sessionId,
          message: `O Gemini não aceita este tipo de MCP remoto: ${title} ficou de fora desta conversa.`
        })
      }

      // A sessão existe antes de retomar, para que os avisos do histórico sejam reconhecidos (e ignorados).
      const draft: Live = {
        rpc,
        emit,
        cwd,
        acpSessionId: resumeId ?? '',
        pending: new Map(),
        textKey: null,
        tools: new Map(),
        replaying: false,
        acceptsImages: init.agentCapabilities?.promptCapabilities?.image === true,
        interrupted: false,
        stopped: false
      }

      let resumed = false
      if (resumeId && init.agentCapabilities?.loadSession) {
        session = { ...draft, replaying: true }
        try {
          await rpc.request('session/load', { sessionId: resumeId, cwd, mcpServers: mcp.servers })
          resumed = true
        } catch {
          emit({
            type: 'note',
            sessionId,
            message: 'Não foi possível retomar a conversa anterior no Gemini; ele começou uma nova.'
          })
        }
        session.replaying = false
      }

      if (!resumed) {
        const created = await rpc.request<NewSessionResponse>('session/new', {
          cwd,
          mcpServers: mcp.servers
        })
        session = { ...(session ?? draft), acpSessionId: created.sessionId, replaying: false }
      }

      const ready = session as Live
      live.set(sessionId, ready)
      emit({ type: 'resume-id', sessionId, resumeId: ready.acpSessionId })
    } catch (err) {
      rpc.close()
      const text = err instanceof Error ? err.message : String(err)
      throw new Error(`Não foi possível iniciar o Gemini: ${friendly(text)}`)
    }
  },

  async send(sessionId, message, images: ImageInput[] = []) {
    const session = sessionOf(sessionId)
    const pictures = session.acceptsImages
      ? await Promise.all(
          images.map(async (image) => ({
            type: 'image' as const,
            mimeType: image.mime,
            data: (await readFile(image.path)).toString('base64')
          }))
        )
      : []
    session.textKey = null
    session.interrupted = false
    session.emit({ type: 'status', sessionId, status: 'running' })

    // O pedido só responde quando o turno inteiro termina; não precisa esperar aqui.
    session.rpc
      .request<PromptResponse>('session/prompt', {
        sessionId: session.acpSessionId,
        prompt: [{ type: 'text', text: message }, ...pictures]
      })
      .then((result) => {
        if (result.stopReason === 'cancelled' || session.interrupted) {
          session.emit({ type: 'note', sessionId, message: 'Resposta interrompida.' })
        } else if (result.stopReason === 'refusal') {
          session.emit({ type: 'error', sessionId, message: 'O Gemini recusou este pedido.' })
        } else if (result.stopReason !== 'end_turn') {
          session.emit({
            type: 'note',
            sessionId,
            message: `A resposta parou antes do fim (${result.stopReason}).`
          })
        }
      })
      .catch((err) => {
        if (session.stopped) return
        const text = err instanceof Error ? err.message : String(err)
        session.emit({ type: 'error', sessionId, message: friendly(text) })
      })
      .finally(() => {
        if (!session.stopped) session.emit({ type: 'status', sessionId, status: 'idle' })
      })
  },

  // O Gemini usa um modelo fixo (GEMINI_MODEL); não há o que trocar.
  async configure() {},

  async respond(sessionId, requestId, allow) {
    const session = sessionOf(sessionId)
    const pending = session.pending.get(requestId)
    if (!pending) throw new Error('Este pedido de autorização não está mais pendente.')
    session.pending.delete(requestId)
    const optionId = pickOption(pending.options, allow)
    session.rpc.respond(
      pending.rpcId,
      optionId
        ? { outcome: { outcome: 'selected', optionId } }
        : { outcome: { outcome: 'cancelled' } }
    )
    session.emit({ type: 'status', sessionId, status: 'running' })
  },

  async interrupt(sessionId) {
    const session = sessionOf(sessionId)
    session.interrupted = true
    session.rpc.notify('session/cancel', { sessionId: session.acpSessionId })
    cancelPending(sessionId, session)
  },

  async stop(sessionId) {
    const session = live.get(sessionId)
    if (!session) return
    session.stopped = true
    live.delete(sessionId)
    session.rpc.close()
  }
}
