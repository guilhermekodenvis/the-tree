// Monta as ferramentas de fora que um agente recebe ao iniciar, numa conversa ou num
// passo de automação: só o que está ligado no app e liberado no projeto (aba
// Configurações). Montado a cada início: mudar algo vale para as próximas conversas.
import type { AgentTools } from '../agents/adapter'
import * as mcpStore from '../mcp/store'
import * as projectSettings from '../projects/settings'
import { toolServerUrls, WEB_SERVER_NAME, WEB_SERVER_TITLE } from './server'

/**
 * `actor`: nome da conversa (ou da automação), para o histórico dos cards do quadro.
 * `owner`: a sessão do agente, dona das abas do navegador com login (fecham com ela).
 */
export async function toolsFor(
  projectId: string,
  actor: string,
  owner: string
): Promise<AgentTools> {
  const urls = await toolServerUrls(projectId, actor, owner)
  const mcp = await mcpStore.resolvedWhere((id) => projectSettings.allows(projectId, `mcp:${id}`))
  // O Navegador com login entra como um MCP com "pedir autorização a cada uso": assim o
  // Claude passa pelo canUseTool e o ChatGPT pergunta antes de cada uso, e o bypass da
  // conversa (e as automações) aprovam sozinhos, como nos outros MCPs.
  if (urls.web) {
    mcp.push({
      id: WEB_SERVER_NAME,
      name: WEB_SERVER_NAME,
      title: WEB_SERVER_TITLE,
      approval: 'ask',
      kind: 'remote',
      transport: 'http',
      url: urls.web,
      headers: {}
    })
  }
  return { treeUrl: urls.tree, mcp }
}
