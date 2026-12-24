// Textos curtos que descrevem o que um agente está fazendo, para a conversa.
import { isAbsolute, relative } from 'node:path'

/** Caminho relativo ao projeto quando o arquivo está dentro dele; senão, o caminho inteiro. */
export function shortPath(path: string, cwd: string): string {
  const rel = relative(cwd, path)
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : path
}

/** Corta textos longos, avisando o tamanho original. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n… (cortado: ${text.length} caracteres no total)`
}

/** Nomes, na conversa, das ferramentas dos conectores do The Tree (tools/server.ts). */
const TREE_TOOLS: Record<string, string> = {
  places_search: 'Google Maps',
  place_details: 'Google Maps',
  browser_open: 'Navegador',
  browser_screenshot: 'Navegador',
  board_list: 'Atividades',
  card_create: 'Atividades',
  card_update: 'Atividades',
  card_move: 'Atividades',
  agents_list: 'Agentes',
  agent_create: 'Agentes',
  agent_update: 'Agentes',
  agent_delete: 'Agentes',
  agent_summary: 'Agentes',
  agent_messages: 'Agentes',
  agent_send: 'Agentes',
  automations_list: 'Automações',
  automation_get: 'Automações',
  automation_create: 'Automações',
  automation_update: 'Automações',
  automation_delete: 'Automações',
  automation_run: 'Automações',
  automation_runs: 'Automações',
  automation_run_get: 'Automações',
  skills_list: 'Skills',
  skill_create: 'Skills',
  skill_add: 'Skills',
  skill_import: 'Skills',
  skill_remove: 'Skills',
  settings_get: 'Configurações',
  settings_update: 'Configurações',
  web_open: 'Navegador com login',
  web_click: 'Navegador com login',
  web_type: 'Navegador com login',
  web_select: 'Navegador com login',
  web_scroll: 'Navegador com login',
  web_back: 'Navegador com login',
  web_read: 'Navegador com login',
  web_screenshot: 'Navegador com login',
  web_close: 'Navegador com login'
}

/** "mcp__the-tree__places_search" (Claude) ou "places_search" (Codex) vira "Google Maps". */
export function treeToolLabel(name: string): string | null {
  const short = name.replace(/^mcp__the-tree(-web)?__/, '')
  return short !== name || name in TREE_TOOLS ? (TREE_TOOLS[short] ?? null) : null
}

/** Ler outro agente, ou escrever para ele, aparece como frase; o manager troca o id pelo nome do agente. */
const AGENT_LINES: Record<string, string> = {
  agent_summary: 'Leu o resumo de ',
  agent_messages: 'Leu as mensagens de ',
  agent_send: 'Mensagem para '
}

/** Frase da linha para as ferramentas do app que têm uma; null = a linha de sempre. */
export function treeToolDetail(name: string, input: unknown): string | null {
  const short = name.replace(/^mcp__the-tree__/, '')
  const line = AGENT_LINES[short]
  if (!line || treeToolLabel(name) === null) return null
  const id = (input as { agent_id?: unknown } | null)?.agent_id
  return line + (typeof id === 'string' ? id : '?')
}

/** A linha com o nome atual do agente no lugar do que a IA usou para citá-lo. */
export function withAgentName(
  detail: string,
  nameOf: (value: string) => string | undefined
): string {
  for (const line of Object.values(AGENT_LINES)) {
    if (!detail.startsWith(line)) continue
    const value = detail.slice(line.length)
    return line + (nameOf(value) ?? value)
  }
  return detail
}

/**
 * Ferramenta de um MCP cadastrado, como o Claude nomeia ("mcp__<nome>__<ferramenta>"):
 * devolve o nome do MCP na tela e a ferramenta, ou null se não for de um MCP conhecido.
 * `titles` liga o nome interno ao nome que o usuário deu.
 */
export function mcpToolLabel(
  name: string,
  titles: Map<string, string>
): { title: string; tool: string } | null {
  const match = /^mcp__(.+?)__(.+)$/.exec(name)
  if (!match) return null
  const title = titles.get(match[1])
  return title ? { title, tool: match[2] } : null
}
