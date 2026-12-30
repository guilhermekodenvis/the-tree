// MCPs cadastrados no The Tree: servidores de ferramentas de fora (o padrão que o
// Claude Code e o Codex usam) que o usuário adiciona em Conectores.
// Dentro do The Tree só valem os MCPs cadastrados aqui (decisão do dono): nada vem do
// Claude Code nem do Codex do computador.
//
// Este arquivo é usado pelos dois lados: a tela lê a configuração colada e monta o
// formulário; o processo principal valida o que chega antes de gravar.

/** 'local': um comando que roda neste computador. 'remote': um endereço na internet. */
export type McpKind = 'local' | 'remote'

/** Como o agente usa as ferramentas: pedindo autorização a cada uso ou sem perguntar. */
export type McpApproval = 'ask' | 'allow'

/** Protocolo de um MCP remoto. 'http' é o atual (Streamable HTTP); 'sse' é o antigo. */
export type McpTransport = 'http' | 'sse'

/**
 * Nomes internos reservados: os servidores de ferramentas do próprio The Tree (o do app
 * e o do navegador até a 0.1.7).
 */
export const RESERVED_MCP_NAMES = ['the-tree', 'the-tree-web']

export const MCP_NAME_PATTERN = /^[a-z0-9_-]{1,40}$/

/**
 * Uma variável (MCP local) ou um cabeçalho (MCP remoto), como a tela mostra. Valor
 * secreto nunca volta do processo principal: a tela só sabe que ele está guardado.
 */
export interface McpEntryInfo {
  name: string
  secret: boolean
  /** Só para valores não secretos. */
  value: string
  /** Secreto já guardado no cofre do Windows. */
  saved: boolean
}

/** MCP cadastrado, como a tela recebe (sem nenhum valor secreto). */
export interface McpServerInfo {
  id: string
  /** Nome que aparece na tela. */
  title: string
  /** Nome que os agentes veem (ferramentas viram mcp__<nome>__...). */
  name: string
  kind: McpKind
  command: string
  args: string[]
  env: McpEntryInfo[]
  url: string
  transport: McpTransport
  headers: McpEntryInfo[]
  approval: McpApproval
  /** Ferramentas encontradas no último teste; null = ainda não testado. */
  toolCount: number | null
  /** Há chave guardada de outro programa ou endereço: ela não vai para o novo (S21). */
  addressChanged: boolean
}

/** Uma variável ou cabeçalho no formulário. */
export interface McpEntryDraft {
  name: string
  /** Vazio num secreto já guardado = manter o que está guardado. */
  value: string
  secret: boolean
  /** Já há um valor secreto guardado para este nome (só ao editar). */
  saved: boolean
  /**
   * O valor colado era um exemplo (ex.: `${API_KEY}`, `<sua-chave>`): o campo vem
   * vazio e destacado, com esta dica do que preencher.
   */
  needsValue?: string
}

/** O que o formulário envia ao salvar (sem id = MCP novo). */
export interface McpDraft {
  id?: string
  title: string
  name: string
  kind: McpKind
  command: string
  args: string[]
  env: McpEntryDraft[]
  url: string
  transport: McpTransport
  headers: McpEntryDraft[]
  approval: McpApproval
}

/** Resultado do botão "Testar". */
export interface McpTestResult {
  tools: { name: string; description: string }[]
}

// ---- Leitura da configuração colada ---------------------------------------------

/**
 * Valores de exemplo que vêm nas instruções dos MCPs e precisam ser trocados pela
 * chave de verdade: ${API_KEY}, $API_KEY, <sua-chave>, {{TOKEN}}, YOUR_API_KEY...
 */
const EXAMPLE_VALUE =
  /\$\{[^}]*\}|^\$[A-Z_][A-Z0-9_]*$|<[^>]+>|\{\{[^}]*\}\}|\byour[_-]?[a-z_-]*(key|token|secret|password)\b|\b[A-Z0-9_]*_HERE\b|\bsua[_-]?(chave|senha)\b|\bseu[_-]?token\b|^x{3,}$|^\*{3,}$|^\.{3}$/i

export function isExampleValue(value: string): boolean {
  return EXAMPLE_VALUE.test(value.trim())
}

/** Dica do campo que veio com um valor de exemplo. */
function exampleHint(name: string, value: string): string {
  const bearer = /^bearer\s/i.test(value.trim())
  if (bearer) return `Preencha a sua chave. O valor deve começar com "Bearer ", ex.: Bearer sua-chave.`
  return name ? 'Preencha a sua chave.' : 'Preencha o valor.'
}

/** "Meu Servidor (Teste)" vira "meu-servidor-teste": só a-z, 0-9, "-" e "_". */
export function slugify(title: string): string {
  const slug = title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 40)
    .replace(/[-_]+$/g, '')
  return slug || 'mcp'
}

/** Nome interno livre: o slug, ou com -2, -3... se já existir (ou for o reservado). */
export function uniqueName(base: string, taken: Iterable<string>): string {
  const used = new Set(taken)
  for (const name of RESERVED_MCP_NAMES) used.add(name)
  const clean = slugify(base)
  if (!used.has(clean)) return clean
  for (let n = 2; ; n++) {
    const suffix = `-${n}`
    const candidate = `${clean.slice(0, 40 - suffix.length)}${suffix}`
    if (!used.has(candidate)) return candidate
  }
}

/** Formulário vazio, para preencher à mão. */
export function emptyDraft(): McpDraft {
  return {
    title: '',
    name: '',
    kind: 'local',
    command: '',
    args: [],
    env: [],
    url: '',
    transport: 'http',
    headers: [],
    approval: 'ask'
  }
}

/** Erro de leitura da configuração colada, já explicado em português simples. */
export class McpConfigError extends Error {}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value)

function entries(raw: unknown, what: string, server: string): McpEntryDraft[] {
  if (raw === undefined || raw === null) return []
  if (!isObject(raw)) {
    throw new McpConfigError(`Em "${server}", ${what} deveria ser uma lista de nome e valor.`)
  }
  return Object.entries(raw).map(([name, value]) => {
    const text = value === null || value === undefined ? '' : String(value)
    const example = isExampleValue(text)
    return {
      name,
      value: example ? '' : text,
      // Tudo começa como secreto: chaves e senhas costumam estar aqui.
      secret: true,
      saved: false,
      ...(example ? { needsValue: exampleHint(name, text) } : {})
    }
  })
}

/** Lê um servidor ({command...} ou {url...}) da configuração colada. */
function serverDraft(title: string, raw: unknown): McpDraft {
  if (!isObject(raw)) {
    throw new McpConfigError(`"${title}" não tem a configuração de um MCP.`)
  }
  const type = String(raw.type ?? raw.transport ?? '').toLowerCase()
  const draft = { ...emptyDraft(), title, approval: 'ask' as const }

  if (typeof raw.command === 'string' && raw.command.trim()) {
    if (type && type !== 'stdio') {
      throw new McpConfigError(`"${title}" tem um comando, mas o tipo "${type}" é de MCP remoto.`)
    }
    const args = raw.args ?? []
    if (!Array.isArray(args)) {
      throw new McpConfigError(`Em "${title}", "args" deveria ser uma lista, como ["-y", "pacote"].`)
    }
    return {
      ...draft,
      kind: 'local',
      command: raw.command.trim(),
      args: args.map(String),
      env: entries(raw.env, '"env"', title)
    }
  }

  const url = raw.url ?? raw.serverUrl ?? raw.httpUrl
  if (typeof url === 'string' && url.trim()) {
    if (type && !['http', 'streamable-http', 'streamablehttp', 'sse'].includes(type)) {
      throw new McpConfigError(
        `O tipo "${type}" de "${title}" não é conhecido. Use "stdio", "http", "streamable-http" ou "sse".`
      )
    }
    return {
      ...draft,
      kind: 'remote',
      url: url.trim(),
      transport: type === 'sse' ? 'sse' : 'http',
      headers: entries(raw.headers ?? raw.http_headers, '"headers"', title)
    }
  }

  if (isObject(raw.oauth) || type === 'oauth') {
    throw new McpConfigError(`"${title}" usa login (OAuth), que o The Tree ainda não aceita.`)
  }
  throw new McpConfigError(
    `"${title}" precisa de "command" (MCP local) ou de "url" (MCP remoto).`
  )
}

/**
 * Lê a configuração colada. Aceita o formato do Claude e do Cursor
 * ({"mcpServers": {...}}), o do VS Code ({"servers": {...}}), um servidor sozinho
 * ({"command"...} ou {"url"...}) e o pedaço `"nome": {...}` copiado de dentro deles.
 * Devolve um formulário por servidor; nomes internos ficam únicos entre si e em
 * relação a `taken`.
 */
export function parseMcpConfig(text: string, taken: Iterable<string> = []): McpDraft[] {
  const trimmed = text.trim()
  if (!trimmed) throw new McpConfigError('Cole a configuração do MCP no campo acima.')

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    // Trecho copiado de dentro de um arquivo maior: "nome": { ... } sem as chaves de fora.
    try {
      parsed = JSON.parse(`{${trimmed.replace(/,\s*$/, '')}}`)
    } catch {
      throw new McpConfigError(
        'Não consegui ler a configuração: ela não está no formato JSON. Confira se copiou o trecho inteiro, com todas as chaves { }.'
      )
    }
  }
  if (!isObject(parsed)) {
    throw new McpConfigError('A configuração deveria começar com { e terminar com }.')
  }

  let servers: [string, unknown][]
  if (isObject(parsed.mcpServers)) servers = Object.entries(parsed.mcpServers)
  else if (isObject(parsed.servers)) servers = Object.entries(parsed.servers)
  else if (isObject(parsed.mcp) && isObject(parsed.mcp.servers)) {
    servers = Object.entries(parsed.mcp.servers)
  } else if ('command' in parsed || 'url' in parsed || 'serverUrl' in parsed) {
    servers = [['', parsed]]
  } else {
    // Um ou mais "nome": { ... } soltos.
    servers = Object.entries(parsed).filter(([, value]) => isObject(value))
    if (servers.length === 0) {
      throw new McpConfigError(
        'Não achei nenhum MCP nesta configuração. Ela costuma ter "mcpServers" ou "servers", com "command" ou "url" dentro.'
      )
    }
  }
  if (servers.length === 0) throw new McpConfigError('A lista de MCPs está vazia.')

  const used = new Set(taken)
  return servers.map(([key, raw]) => {
    const draft = serverDraft(key || 'MCP', raw)
    // Sem nome na configuração, o nome vem do pacote ou do endereço.
    const title = key || guessTitle(draft)
    const name = uniqueName(title, used)
    used.add(name)
    return { ...draft, title, name }
  })
}

/** "npx -y @empresa/server-busca" vira "server-busca"; "https://mcp.site.com/x", "mcp.site.com". */
function guessTitle(draft: McpDraft): string {
  if (draft.kind === 'remote') {
    try {
      return new URL(draft.url).hostname
    } catch {
      return 'MCP remoto'
    }
  }
  const pkg = [...draft.args].reverse().find((arg) => !arg.startsWith('-'))
  const base = (pkg ?? draft.command).split(/[\\/]/).pop() ?? ''
  return base.replace(/@([\d.^~*x-]+|latest|next)$/i, '').replace(/\.(js|py|exe|cmd)$/i, '') || 'MCP'
}
