// Servidor de ferramentas do The Tree, no protocolo MCP (o padrão que o Claude
// Code e o Codex usam para ferramentas de fora).
//
// Roda dentro do app, só em 127.0.0.1, num endereço com um código aleatório que
// muda a cada abertura. Cada agente recebe o endereço ao iniciar (claude.ts e
// codex.ts) e passa a ver as ferramentas dos conectores ligados (Google Maps e
// Navegador) e as do quadro do projeto (Atividades, em board.ts). O Navegador com login
// (web.ts) responde num segundo endereço, ".../web", visto pelos agentes como outro
// servidor (the-tree-web), que pede autorização a cada uso. A lista é montada a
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
import { QUICK_PROJECT_ID, type ProjectToolGroup, type ToolConnectorId } from '../../shared/types'
import { BOARD_TOOLS } from './board'
import { PROJECT_TOOLS } from './project'
import { TALK_TOOLS } from './talk'
import * as browser from './browser'
import * as maps from './maps'
import * as web from './web'
import { isConnected, TOOL_CONNECTORS } from './state'
import * as projectSettings from '../projects/settings'

/** Nome do servidor visto pelos agentes (as ferramentas viram mcp__the-tree__...). */
export const TOOL_SERVER_NAME = 'the-tree'

/**
 * Segundo servidor, só com o Navegador com login (mcp__the-tree-web__...). Fica à parte
 * porque, ao contrário das outras ferramentas do app, cada uso pede autorização (mexe
 * em contas reais do dono e pode gastar dinheiro): os agentes o recebem como um MCP
 * com "pedir autorização a cada uso".
 */
export const WEB_SERVER_NAME = 'the-tree-web'
export const WEB_SERVER_TITLE = 'Navegador com login'

export type Content =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

/**
 * Grupo de ferramentas: um conector do app, ou uma parte do projeto (o quadro e as abas
 * Agentes, Automações, Skills e Configurações).
 */
export type ToolGroup = ToolConnectorId | ProjectToolGroup

/**
 * Quem está chamando: o projeto da conversa, o nome dela (ou da automação) e a sessão
 * (`owner`), dona das abas do navegador com login que abrir.
 */
export interface Caller {
  projectId: string
  actor: string
  owner: string
}

export interface ToolDef {
  connector: ToolGroup
  name: string
  description: string
  inputSchema: Record<string, unknown>
  /** Pode ficar esperando o dono responder um cartão (minutos ou horas). */
  waits?: true
  /** `signal`: o agente desistiu de esperar a resposta. */
  run(args: Record<string, unknown>, caller: Caller, signal: AbortSignal): Promise<Content[]>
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
  },
  ...webTools()
]

/** Ferramentas do Navegador com login (tools/web.ts). Todas devolvem o retrato da aba. */
function webTools(): ToolDef[] {
  const tab = { type: 'string', description: 'O tab_id devolvido por web_open (ex.: "aba-1").' }
  const ref = { type: 'string', description: 'A ref do elemento no retrato (ex.: "e12").' }
  const portrait =
    'Devolve o retrato atualizado da aba: title, url, text (texto visível) e elements (clicáveis e ' +
    'campos, cada um com ref).'
  const def = (
    name: string,
    description: string,
    properties: Record<string, unknown>,
    required: string[],
    run: ToolDef['run']
  ): ToolDef => ({
    connector: 'web',
    name,
    description,
    inputSchema: { type: 'object', properties, required },
    run
  })
  return [
    def(
      'web_open',
      'Abre um site no navegador com login do dono (o Chrome dele, com as contas já logadas: ' +
        'Search Console, Google Ads etc.) numa aba nova, que continua aberta para as próximas ' +
        `ferramentas. Devolve tab_id e o retrato da página. ${portrait} No máximo 3 abas por ` +
        'conversa; aba parada por 10 minutos fecha sozinha. Se a resposta trouxer precisa_login, ' +
        'NÃO tente entrar: peça ao dono para entrar no site e pare.',
      { url: { type: 'string', description: 'Endereço do site (com ou sem https://).' } },
      ['url'],
      async (args, caller) => json(await web.openTab(caller.owner, args.url))
    ),
    def(
      'web_click',
      `Clica num elemento da aba (link, botão, aba, caixa de seleção). ${portrait}`,
      { tab_id: tab, ref },
      ['tab_id', 'ref'],
      async (args, caller) => json(await web.click(caller.owner, args.tab_id, args.ref))
    ),
    def(
      'web_type',
      'Escreve num campo da aba (substitui o que havia). Campos de senha são recusados: quem ' +
        `entra nas contas é o dono. ${portrait}`,
      {
        tab_id: tab,
        ref,
        text: { type: 'string', description: 'O texto a escrever.' },
        submit: { type: 'boolean', description: 'Apertar Enter depois de escrever (padrão: não).' }
      },
      ['tab_id', 'ref', 'text'],
      async (args, caller) =>
        json(await web.type(caller.owner, args.tab_id, args.ref, args.text, args.submit === true))
    ),
    def(
      'web_select',
      `Escolhe uma opção numa lista (elemento do tipo "lista", com "opcoes"). ${portrait}`,
      {
        tab_id: tab,
        ref,
        option: { type: 'string', description: 'O texto da opção, como aparece em "opcoes".' }
      },
      ['tab_id', 'ref', 'option'],
      async (args, caller) =>
        json(await web.select(caller.owner, args.tab_id, args.ref, args.option))
    ),
    def(
      'web_scroll',
      'Rola a página para baixo ou para cima (ou até um elemento, com ref), para ver o que está ' +
        `fora da tela. ${portrait}`,
      {
        tab_id: tab,
        direction: { type: 'string', enum: ['down', 'up'], description: 'Padrão: down.' },
        ref: { type: 'string', description: 'Opcional: rolar até este elemento.' }
      },
      ['tab_id'],
      async (args, caller) =>
        json(await web.scroll(caller.owner, args.tab_id, args.direction, args.ref))
    ),
    def(
      'web_back',
      `Volta para a página anterior da aba. ${portrait}`,
      { tab_id: tab },
      ['tab_id'],
      async (args, caller) => json(await web.back(caller.owner, args.tab_id))
    ),
    def(
      'web_read',
      `Lê a aba de novo, sem fazer nada (útil depois de esperar a página carregar). ${portrait}`,
      { tab_id: tab },
      ['tab_id'],
      async (args, caller) => json(await web.read(caller.owner, args.tab_id))
    ),
    def(
      'web_screenshot',
      'Tira um print (imagem JPEG) da aba, para ver gráficos e o visual da página.',
      {
        tab_id: tab,
        full_page: { type: 'boolean', description: 'A página inteira em vez da parte visível.' }
      },
      ['tab_id'],
      async (args, caller) => {
        const shot = await web.screenshot(caller.owner, args.tab_id, args.full_page === true)
        return [
          { type: 'image', data: shot.image, mimeType: 'image/jpeg' },
          { type: 'text', text: JSON.stringify({ title: shot.title, url: shot.url }) }
        ]
      }
    ),
    def(
      'web_close',
      'Fecha a aba quando não precisar mais dela.',
      { tab_id: tab },
      ['tab_id'],
      async (args, caller) => [{ type: 'text', text: web.close(caller.owner, args.tab_id) }]
    )
  ]
}

const ALL_TOOLS: ToolDef[] = [...TOOLS, ...BOARD_TOOLS, ...PROJECT_TOOLS, ...TALK_TOOLS]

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
  // O quadro e as abas do projeto não têm o que ligar no app: valem se o projeto liberar.
  // Chats rápidos não têm projeto (nem quadro, automações...).
  if (projectId !== QUICK_PROJECT_ID) {
    for (const group of PROJECT_GROUPS) {
      if (await projectSettings.allows(projectId, group)) on.add(group)
    }
  }
  return ALL_TOOLS.filter((tool) => on.has(tool.connector))
}

const PROJECT_GROUPS: ProjectToolGroup[] = [
  'board',
  'agents',
  'agents-talk',
  'automations',
  'skills',
  'settings'
]

interface RpcMessage {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

const GROUP_NAMES: Record<ToolGroup, string> = {
  maps: 'Google Maps',
  browser: 'Navegador',
  web: 'Navegador com login',
  board: 'Atividades (o quadro kanban do projeto)',
  agents: 'Agentes (as conversas da aba Agentes do projeto)',
  'agents-talk': 'Conversa entre agentes (ler o que outros agentes do projeto decidiram e escrever para eles)',
  automations: 'Automações do projeto',
  skills: 'Skills do projeto',
  settings: 'Configurações do projeto'
}

/**
 * Quanto um agente espera por uma ferramenta do app: um dia, porque a resposta pode
 * depender de o dono clicar num cartão. Os padrões dos dois agentes desistem em minutos.
 */
export const OWNER_WAIT_MS = 24 * 60 * 60 * 1000

/** Qual dos dois servidores: o do app ('tree') ou o do Navegador com login ('web'). */
type Scope = 'tree' | 'web'

const inScope = (tool: ToolDef, scope: Scope): boolean =>
  (tool.connector === 'web') === (scope === 'web')

/** Quando usar cada navegador, para o agente não usar as contas do dono à toa. */
const WEB_GUIDE =
  'O Navegador com login (ferramentas web_*, servidor the-tree-web) usa as contas do dono já ' +
  'logadas no Chrome dele (Search Console, Google Ads etc.): use só quando o site precisa ' +
  'dessas contas. Para sites públicos prefira o Navegador sem login (browser_open), se estiver ' +
  'na lista. Cada uso do navegador com login pede autorização ao dono. Nunca tente entrar numa ' +
  'conta nem digitar senhas: se uma resposta trouxer precisa_login, peça ao dono para entrar no ' +
  'site em Conectores → Navegador com login e pare. Feche as abas com web_close ao terminar.'

/**
 * Instruções do servidor, só com as ferramentas que este projeto tem: citar as que
 * estão desligadas fazia o agente achar que elas existiam.
 */
function instructions(tools: ToolDef[], scope: Scope): string {
  const all: ToolGroup[] = [...TOOL_CONNECTORS, ...PROJECT_GROUPS]
  const groups = all.filter((id) => tools.some((t) => t.connector === id)).map(
    (id) =>
      `${GROUP_NAMES[id]} (${tools
        .filter((t) => t.connector === id)
        .map((t) => t.name)
        .join(', ')})`
  )
  const hasWeb = tools.some((t) => t.connector === 'web')
  if (scope === 'web') return WEB_GUIDE
  return (
    `Ferramentas do The Tree liberadas neste projeto: ${groups.join('; ') || 'nenhuma'}. ` +
    'Se uma ferramenta pedida por uma skill não estiver na lista, o conector dela está ' +
    'desligado ou bloqueado neste projeto: avise em vez de inventar dados.' +
    (hasWeb ? ` ${WEB_GUIDE}` : '')
  )
}

async function handle(
  caller: Caller,
  scope: Scope,
  message: RpcMessage,
  signal: AbortSignal
): Promise<unknown | null> {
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
        serverInfo:
          scope === 'web'
            ? { name: WEB_SERVER_NAME, title: WEB_SERVER_TITLE, version: app.getVersion() }
            : { name: TOOL_SERVER_NAME, title: 'The Tree', version: app.getVersion() },
        instructions: instructions(await activeTools(projectId), scope)
      })
    case 'ping':
      return reply({})
    case 'tools/list':
      return reply({
        tools: (await activeTools(projectId))
          .filter((t) => inScope(t, scope))
          .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
      })
    case 'tools/call': {
      const name = String(message.params?.name ?? '')
      const tool = (await activeTools(projectId)).find(
        (t) => t.name === name && inScope(t, scope)
      )
      if (!tool) {
        const known = ALL_TOOLS.find((t) => t.name === name)
        const blocked = known && !(await projectSettings.allows(projectId, known.connector))
        return reply({
          content: [
            {
              type: 'text',
              text: blocked
                ? 'Esta ferramenta está bloqueada neste projeto.'
                : `A ferramenta ${name} não está disponível: o conector dela está desligado no The Tree ou bloqueado nas configurações deste projeto.`
            }
          ],
          isError: true
        })
      }
      try {
        const args = (message.params?.arguments ?? {}) as Record<string, unknown>
        return reply({ content: await tool.run(args, caller, signal) })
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
  const key = `${caller.projectId}\n${caller.actor}\n${caller.owner}`
  let code = codeOf.get(key)
  if (!code) {
    code = randomBytes(12).toString('hex')
    codeOf.set(key, code)
    callerOf.set(code, caller)
  }
  return code
}

const WAITING_TOOLS = new Set(ALL_TOOLS.filter((t) => t.waits).map((t) => t.name))

/** A resposta pode depender do dono: precisa ir em partes (ver keepOpen). */
const mayWait = (message: RpcMessage): boolean =>
  message.method === 'tools/call' && WAITING_TOOLS.has(String(message.params?.name))

/**
 * Começa a responder já e manda um sinal de vez em quando, para a conexão não cair por
 * falta de movimento enquanto o dono não responde (ver também OWNER_WAIT_MS).
 */
function keepOpen(res: ServerResponse): (reply: unknown) => void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
  res.write(': aguardando\n\n')
  const beat = setInterval(() => res.write(': aguardando\n\n'), 15_000)
  res.on('close', () => clearInterval(beat))
  return (reply) => {
    clearInterval(beat)
    res.end(`event: message\ndata: ${JSON.stringify(reply)}\n\n`)
  }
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
      // ".../<código>" é o servidor do app; ".../<código>/web", o do Navegador com login.
      const rest = req.url?.startsWith(`${path}/`) ? req.url.slice(path.length + 1) : ''
      const [code, suffix] = rest.split('/', 2)
      const scope: Scope = suffix === 'web' ? 'web' : 'tree'
      const caller = code && (suffix === undefined || suffix === 'web') ? callerOf.get(code) : undefined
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
        const gone = new AbortController()
        res.on('close', () => gone.abort())
        const stream =
          !batch && mayWait(parsed) && req.headers.accept?.includes('text/event-stream')
            ? keepOpen(res)
            : null
        const replies = (
          await Promise.all(messages.map((m) => handle(caller, scope, m, gone.signal)))
        ).filter((r) => r !== null)
        if (stream) {
          stream(replies[0])
          return
        }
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
 * Endereços dos dois servidores para um agente deste projeto que está iniciando; null
 * no que não tiver nenhuma ferramenta ligada no app e liberada no projeto (aí o agente
 * nem fica sabendo). `actor` é o nome da conversa (ou da automação), que aparece no
 * histórico dos cards que o agente mexer; `owner` é a sessão, dona das abas do
 * navegador com login.
 */
export async function toolServerUrls(
  projectId: string,
  actor: string,
  owner: string
): Promise<{ tree: string | null; web: string | null }> {
  const tools = await activeTools(projectId)
  const hasTree = tools.some((t) => inScope(t, 'tree'))
  const hasWeb = tools.some((t) => inScope(t, 'web'))
  if (!hasTree && !hasWeb) return { tree: null, web: null }
  const url = `${await start()}/${callerCode({ projectId, actor, owner })}`
  return { tree: hasTree ? url : null, web: hasWeb ? `${url}/web` : null }
}

/** A sessão terminou: o código dela deixa de valer e as abas do navegador com login fecham. */
export function releaseCaller(owner: string): void {
  for (const [code, caller] of callerOf) {
    if (caller.owner !== owner) continue
    callerOf.delete(code)
    codeOf.delete(`${caller.projectId}\n${caller.actor}\n${caller.owner}`)
  }
  web.closeTabsOf(owner)
}

export function stopToolServer(): void {
  server?.close()
  server = null
  base = null
  starting = null
  codeOf.clear()
  callerOf.clear()
}
