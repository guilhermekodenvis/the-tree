// Botão "Testar" de um MCP: o app se conecta a ele com o cliente oficial do MCP,
// lista as ferramentas e fecha. Os erros viram instruções do que fazer.
//
// No Windows, comandos como npx, uvx e pnpm são arquivos .cmd, que o Node não inicia
// direto. O cliente oficial inicia pelo cross-spawn, que já resolve isso; o Claude
// Code, o Codex e o Gemini CLI também (conferido no teste). Por isso o comando vai
// como foi cadastrado, sem "cmd /c" na frente.
import { homedir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { McpTestResult } from '../../shared/mcp'
import { LOCAL_START_TIMEOUT_MS, commandNotFound, findCommand } from './command'
import type { ResolvedMcp } from './store'

/** Um remoto responde em segundos ou não responde (o local espera mais: ver command.ts). */
const REMOTE_TIMEOUT_MS = 30_000

/** Tira dos textos de erro qualquer valor secreto (um servidor pode repetir o que recebeu). */
function redact(message: string, server: ResolvedMcp): string {
  const secrets = Object.values(server.kind === 'local' ? server.env : server.headers)
    .filter((v) => v.length >= 4)
    .sort((a, b) => b.length - a.length)
  return secrets.reduce((text, secret) => text.split(secret).join('•••'), message)
}

function friendly(err: unknown, server: ResolvedMcp, stderr: string): string {
  const code = (err as { code?: unknown })?.code
  const message = err instanceof Error ? err.message : String(err)
  if (code === 401 || code === 403 || /\b(401|403)\b|unauthori[sz]ed|forbidden/i.test(message)) {
    return 'A chave foi recusada pelo servidor. Confira a chave.'
  }
  if (typeof code === 'number' && code === 404) {
    return 'O endereço não tem um MCP (o servidor respondeu "não encontrado"). Confira o endereço.'
  }
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|ECONNRESET/i.test(message)) {
    return 'Não foi possível conectar ao endereço. Confira se o servidor está no ar e se o endereço está certo.'
  }
  if (code === 'ENOENT' && server.kind === 'local') return commandNotFound(server.command)
  if (/Connection closed/i.test(message) && server.kind === 'local') {
    const tail = stderr.trim().split(/\r?\n/).slice(-4).join('\n')
    return tail
      ? `O MCP fechou logo ao iniciar. Ele disse:\n${tail}`
      : 'O MCP fechou logo ao iniciar. Confira o comando e os argumentos.'
  }
  return `O MCP não funcionou: ${message}`
}

/** Conecta, lista as ferramentas e fecha. Erros já vêm em português e sem segredos. */
export async function testMcp(server: ResolvedMcp): Promise<McpTestResult> {
  if (server.kind === 'local' && !findCommand(server.command)) {
    throw new Error(commandNotFound(server.command))
  }

  let stderr = ''
  const transport =
    server.kind === 'local'
      ? new StdioClientTransport({
          command: server.command,
          args: server.args,
          // Na pasta do próprio app (que tem package.json), o npx travou por minutos;
          // na pasta do usuário inicia em segundos. Os agentes usam a pasta do projeto.
          cwd: homedir(),
          // O MCP herda o ambiente do app (PATH, pasta do usuário) mais as variáveis dele.
          env: { ...(process.env as Record<string, string>), ...server.env },
          stderr: 'pipe'
        })
      : server.transport === 'sse'
        ? new SSEClientTransport(new URL(server.url), { requestInit: { headers: server.headers } })
        : new StreamableHTTPClientTransport(new URL(server.url), {
            requestInit: { headers: server.headers }
          })
  if (transport instanceof StdioClientTransport) {
    transport.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-4000)
    })
  }

  const client = new Client({ name: 'the-tree', version: '1.0.0' })
  const limit = server.kind === 'local' ? LOCAL_START_TIMEOUT_MS : REMOTE_TIMEOUT_MS
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`O MCP não respondeu em ${limit / 1000} segundos.`)),
      limit
    )
  })
  try {
    const work = (async () => {
      await client.connect(transport)
      const tools: McpTestResult['tools'] = []
      let cursor: string | undefined
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined)
        for (const tool of page.tools) {
          tools.push({ name: tool.name, description: (tool.description ?? '').trim() })
        }
        cursor = page.nextCursor
      } while (cursor)
      return { tools }
    })()
    return await Promise.race([work, timeout])
  } catch (err) {
    const message =
      err instanceof Error && err.message.startsWith('O MCP não respondeu')
        ? err.message
        : friendly(err, server, stderr)
    throw new Error(redact(message, server))
  } finally {
    clearTimeout(timer)
    await client.close().catch(() => undefined)
  }
}
