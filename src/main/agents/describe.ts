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
