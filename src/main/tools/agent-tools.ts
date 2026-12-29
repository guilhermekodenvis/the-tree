// Monta as ferramentas de fora que um agente recebe ao iniciar, numa conversa ou num
// passo de automação: só o que está ligado no app e liberado no projeto (aba
// Configurações). Montado a cada início: mudar algo vale para as próximas conversas.
import type { AgentTools } from '../agents/adapter'
import * as mcpStore from '../mcp/store'
import * as projectSettings from '../projects/settings'
import { toolServerUrl } from './server'

/**
 * `actor`: nome da conversa (ou da automação), para o histórico dos cards do quadro.
 * `owner`: a sessão do agente, dona das abas do navegador (fecham com ela).
 */
export async function toolsFor(
  projectId: string,
  actor: string,
  owner: string
): Promise<AgentTools> {
  const treeUrl = await toolServerUrl(projectId, actor, owner)
  const mcp = await mcpStore.resolvedWhere((id) => projectSettings.allows(projectId, `mcp:${id}`))
  return { treeUrl, mcp }
}
