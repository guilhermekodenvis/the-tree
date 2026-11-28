// Servidor de ferramentas do The Tree, no protocolo MCP (o padrão que o Claude
// Code e o Codex usam para ferramentas de fora).
//
// Roda dentro do app, só em 127.0.0.1, num endereço com um código aleatório que
// muda a cada abertura. Cada agente recebe o endereço ao iniciar (claude.ts e
// codex.ts) e passa a ver as ferramentas dos conectores ligados (Google Maps e
// Navegador) e as do quadro do projeto (Atividades, em board.ts). A lista é montada a
// cada pedido, então ligar ou desligar algo vale para as conversas que começarem
// depois.
//
// O endereço termina com um código de quem chama (projeto + nome da conversa): assim o
// servidor sabe de qual projeto é o pedido, respeita o que a aba Configurações dele
// liberou e só mexe no quadro desse projeto.
//
// Implementa só o necessário do MCP por HTTP (initialize, tools/list, tools/call),
// respondendo em JSON, sem sessão.
import { app } from 'electron'
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { QUICK_PROJECT_ID, type ToolConnectorId } from '../../shared/types'
import { BOARD_TOOLS } from './board'
import * as browser from './browser'
import * as maps from './maps'
import { isConnected, TOOL_CONNECTORS } from './state'
import * as projectSettings from '../projects/settings'

/** Nome do servidor visto pelos agentes (as ferramentas viram mcp__the-tree__...). */
export const TOOL_SERVER_NAME = 'the-tree'

export type Content =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

/** Grupo de ferramentas: um conector do app, ou "board" (Atividades, o quadro do projeto). */
export type ToolGroup = ToolConnectorId | 'board'

/** Quem está chamando: o projeto da conversa e o nome dela (ou da automação). */
export interface Caller {
  projectId: string
  actor: string
}

export interface ToolDef {
  connector: ToolGroup
  name: string
  description: string
  inputSchema: Record<string, unknown>
  run(args: Record<string, unknown>, caller: Caller): Promise<Content[]>
}

const json = (value: unknown): Content[] => [{ type: 'text', text: JSON.stringify(value, null, 1) }]
const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

const TOOLS: ToolDef[] = [
  {
    connector: 'maps',
    name: 'places_search',
    description:
      'Pesquisa negócios e lugares no Google Maps (Places API). Aceita várias consultas de uma vez ' +
      '(ex.: "costureira Braga"). Para cada lugar devolve place_id, name, address, category, rating, ' +
      'rating_count, phone_number (formato internacional sem espaços, ex.: +351912345678), website, ' +
      'maps_url, business_status e até 5 avaliações (reviews) com autor, nota, idioma e texto. ' +
      'Cada consulta é cobrada pelo Google; não repita consultas iguais.',
    inputSchema: {
      type: 'object',
      properties: {
        queries: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 10,
          description: 'Consultas de texto, até 10 (ex.: ["mudanças Porto", "estofador Braga"]).'
        },
        max_results_per_query: {
          type: 'integer',
          minimum: 1,
          maximum: 60,
          description: 'Resultados por consulta (padrão 20, máximo 60).'
        },
        include_reviews: {
          type: 'boolean',
          description: 'Trazer as avaliações (padrão: sim). Sem elas a pesquisa custa menos.'
        },
        language: { type: 'string', description: 'Idioma dos resultados (padrão "pt").' },
        region: { type: 'string', description: 'Código do país, ex.: "PT" ou "BR".' }
      },
      required: ['queries']
    },
    async run(args) {
      const raw = Array.isArray(args.queries) ? args.queries : [args.query]
      const queries = raw
        .map(str)
        .filter((q): q is string => !!q)
        .slice(0, 10)
      if (queries.length === 0) throw new Error('Informe ao menos uma consulta em "queries".')
      const results = await Promise.allSettled(
        queries.map((query) =>
          maps.searchText({
            query,
            maxResults:
              typeof args.max_results_per_query === 'number' ? args.max_results_per_query : 20,
            includeReviews: args.include_reviews !== false,
            language: str(args.language),
            region: str(args.region)
          })
        )
      )
      // Se todas falharam pelo mesmo motivo (chave, faturamento), vira erro do pedido.
      if (results.every((r) => r.status === 'rejected')) {
        throw (results[0] as PromiseRejectedResult).reason
      }
      return json(
        results.map((r, i) =>
          r.status === 'fulfilled'
            ? r.value
            : { query: queries[i], error: (r.reason as Error).message ?? String(r.reason) }
        )
      )
    }
  },
  {
    connector: 'maps',
    name: 'place_details',
    description:
      'Detalhes de um lugar do Google Maps pelo place_id: os mesmos campos de places_search, ' +
      'mais horário de funcionamento e as avaliações.',
    inputSchema: {
      type: 'object',
      properties: {
        place_id: { type: 'string', description: 'O place_id devolvido por places_search.' },
        language: { type: 'string', description: 'Idioma (padrão "pt").' }
      },
      required: ['place_id']
    },
    async run(args) {
      const id = str(args.place_id)
      if (!id) throw new Error('Informe o place_id.')
      return json(await maps.details(id, str(args.language)))
    }
  },
  {
    connector: 'browser',
    name: 'browser_open',
    description:
      'Abre um site num navegador de verdade (Chromium, sem login nenhum), espera carregar e ' +
      'devolve: final_url, http_status, title, description, o texto visível (text), os links, os ' +
      'links de WhatsApp e, em "chat", os sinais de chat de atendimento encontrados: fornecedores ' +
      'conhecidos de chat ao vivo ou com IA (ai_or_live_chat_vendors: tidio, intercom, ' +
      'gohighlevel, chatbase...), variáveis globais desses widgets, elementos e scripts com "chat" ' +
      'ou "bot" no nome. Se o site não abrir, devolve "error" (ex.: domínio inexistente, site fora ' +
      'do ar). Opcional: "script", corpo de uma função async rodada na página depois de carregar; ' +
      'o valor do `return` volta em script_result.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Endereço do site (com ou sem https://).' },
        wait: {
          type: 'number',
          minimum: 0,
          maximum: 20,
          description:
            'Segundos de espera depois de carregar, para widgets que chegam depois (padrão 4).'
        },
        script: {
          type: 'string',
          description:
            'JavaScript opcional: corpo de uma função async (pode usar await). Use return para devolver um valor que vire JSON.'
        }
      },
      required: ['url']
    },
    async run(args) {
      const url = str(args.url)
      if (!url) throw new Error('Informe o endereço em "url".')
      return json(
        await browser.openPage({
          url,
          wait: typeof args.wait === 'number' ? args.wait : undefined,
          script: typeof args.script === 'string' ? args.script : undefined
        })
      )
    }
  },
  {
    connector: 'browser',
    name: 'browser_screenshot',
    description:
      'Abre um site e devolve um print (imagem) da página, para você ver como ele aparece. ' +
      'Use full_page para a página inteira (até 6000 px de altura).',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Endereço do site.' },
        wait: { type: 'number', minimum: 0, maximum: 20, description: 'Espera extra em segundos.' },
        full_page: { type: 'boolean', description: 'Página inteira em vez da parte visível.' }
      },
      required: ['url']
    },
    async run(args) {
      const url = str(args.url)
      if (!url) throw new Error('Informe o endereço em "url".')
      const shot = await browser.screenshot({
        url,
        wait: typeof args.wait === 'number' ? args.wait : undefined,
        fullPage: args.full_page === true
      })
      if (!shot.image) throw new Error(shot.error ?? 'Não foi possível tirar o print.')
      return [
        { type: 'image', data: shot.image, mimeType: 'image/jpeg' },
        { type: 'text', text: JSON.stringify({ title: shot.title, final_url: shot.final_url }) }
      ]
    }
  }
]

/**
 * Ferramentas que um agente deste projeto vê: conector ligado no app e liberado no
 * projeto. Atividades não tem o que ligar no app (o quadro é do projeto): vale se o
 * projeto liberar; chats rápidos não têm quadro.
 */
async function activeTools(projectId: string): Promise<ToolDef[]> {
  const on = new Set<ToolGroup>()
  for (const id of TOOL_CONNECTORS) {
    if ((await isConnected(id)) && (await projectSettings.allows(projectId, id))) on.add(id)
  }
  if (projectId !== QUICK_PROJECT_ID && (await projectSettings.allows(projectId, 'board'))) {
    on.add('board')
  }
  return [...TOOLS, ...BOARD_TOOLS].filter((tool) => on.has(tool.connector))
}

interface RpcMessage {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

const GROUP_NAMES: Record<ToolGroup, string> = {
  maps: 'Google Maps',
  browser: 'Navegador',
  board: 'Atividades (o quadro kanban do projeto)'
}

/**
 * Instruções do servidor, só com as ferramentas que este projeto tem: citar as que
 * estão desligadas fazia o agente achar que elas existiam.
 */
function instructions(tools: ToolDef[]): string {
  const all: ToolGroup[] = [...TOOL_CONNECTORS, 'board']
  const groups = all.filter((id) => tools.some((t) => t.connector === id)).map(
    (id) =>
      `${GROUP_NAMES[id]} (${tools
        .filter((t) => t.connector === id)
        .map((t) => t.name)
        .join(', ')})`
  )
  return (
    `Ferramentas do The Tree liberadas neste projeto: ${groups.join('; ') || 'nenhuma'}. ` +
    'Se uma ferramenta pedida por uma skill não estiver na lista, o conector dela está ' +
    'desligado ou bloqueado neste projeto: avise em vez de inventar dados.'
  )
}

async function handle(caller: Caller, message: RpcMessage): Promise<unknown | null> {
  const { projectId } = caller
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: message.id ?? null, result })
  const fail = (code: number, text: string) => ({
    jsonrpc: '2.0',
    id: message.id ?? null,
    error: { code, message: text }
  })
  // Avisos (sem id) não têm resposta.
  if (message.id === undefined || message.id === null) return null

  switch (message.method) {
    case 'initialize':
      return reply({
        protocolVersion:
          typeof message.params?.protocolVersion === 'string'
            ? message.params.protocolVersion
            : '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: TOOL_SERVER_NAME, title: 'The Tree', version: app.getVersion() },
        instructions: instructions(await activeTools(projectId))
      })
    case 'ping':
      return reply({})
    case 'tools/list':
      return reply({
        tools: (await activeTools(projectId)).map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema
        }))
      })
    case 'tools/call': {
      const name = String(message.params?.name ?? '')
      const tool = (await activeTools(projectId)).find((t) => t.name === name)
      if (!tool) {
        return reply({
          content: [
            {
              type: 'text',
              text: `A ferramenta ${name} não está disponível: o conector dela está desligado no The Tree ou bloqueado nas configurações deste projeto.`
            }
          ],
          isError: true
        })
      }
      try {
        const args = (message.params?.arguments ?? {}) as Record<string, unknown>
        return reply({ content: await tool.run(args, caller) })
      } catch (err) {
        return reply({
          content: [{ type: 'text', text: (err as Error).message ?? String(err) }],
          isError: true
        })
      }
    }
    default:
      return fail(-32601, `Método não suportado: ${message.method}`)
  }
}

let server: Server | null = null
let base: string | null = null
let starting: Promise<string> | null = null

// Código de cada quem-chama (projeto + nome da conversa ou automação) no endereço, e o
// caminho de volta. É aleatório, para o endereço de um projeto não dar para adivinhar a
// partir do de outro. O nome vai no histórico dos cards ("por um agente (Claude 1)").
const codeOf = new Map<string, string>()
const callerOf = new Map<string, Caller>()

function callerCode(caller: Caller): string {
  const key = `${caller.projectId}\n${caller.actor}`
  let code = codeOf.get(key)
  if (!code) {
    code = randomBytes(12).toString('hex')
    codeOf.set(key, code)
    callerOf.set(code, caller)
  }
  return code
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 1_000_000) {
        reject(new Error('Pedido grande demais.'))
        req.destroy()
      } else chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function start(): Promise<string> {
  if (base) return Promise.resolve(base)
  if (starting) return starting
  const token = randomBytes(24).toString('hex')
  const path = `/mcp/${token}`

  starting = new Promise<string>((resolve, reject) => {
    const srv = createServer((req, res) => void serve(req, res))
    let port = 0

    async function serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
      // Só agentes deste computador: nada de páginas da web (Origin) nem outro
      // endereço (proteção contra DNS rebinding), e só com o código do caminho e o
      // de um projeto conhecido.
      const caller = req.url?.startsWith(`${path}/`)
        ? callerOf.get(req.url.slice(path.length + 1))
        : undefined
      if (!caller || req.headers.origin || req.headers.host !== `127.0.0.1:${port}`) {
        res.writeHead(404).end()
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { Allow: 'POST' }).end()
        return
      }
      try {
        const parsed = JSON.parse(await readBody(req)) as RpcMessage | RpcMessage[]
        const batch = Array.isArray(parsed)
        const messages = batch ? parsed : [parsed]
        const replies = (await Promise.all(messages.map((m) => handle(caller, m)))).filter(
          (r) => r !== null
        )
        if (replies.length === 0) {
          res.writeHead(202).end()
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(batch ? replies : replies[0]))
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: (err as Error).message }
          })
        )
      }
    }

    srv.on('error', (err) => {
      starting = null
      reject(err)
    })
    srv.listen(0, '127.0.0.1', () => {
      port = (srv.address() as AddressInfo).port
      server = srv
      base = `http://127.0.0.1:${port}${path}`
      resolve(base)
    })
  })
  return starting
}

/**
 * Endereço do servidor para um agente deste projeto que está iniciando, ou null se
 * nenhuma ferramenta estiver ligada no app e liberada no projeto (aí o agente nem
 * fica sabendo). `actor` é o nome da conversa (ou da automação), que aparece no
 * histórico dos cards que o agente mexer.
 */
export async function toolServerUrl(projectId: string, actor: string): Promise<string | null> {
  if ((await activeTools(projectId)).length === 0) return null
  return `${await start()}/${callerCode({ projectId, actor })}`
}

export function stopToolServer(): void {
  server?.close()
  server = null
  base = null
  starting = null
  codeOf.clear()
  callerOf.clear()
}
