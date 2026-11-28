// Monta as ferramentas de fora que um agente recebe ao iniciar, numa conversa ou num
// passo de automação: só o que está ligado no app e liberado no projeto (aba
// Configurações). Montado a cada início: mudar algo vale para as próximas conversas.
import type { AgentTools } from '../agents/adapter'
import * as mcpStore from '../mcp/store'
import * as projectSettings from '../projects/settings'
import { toolServerUrl } from './server'

/** `actor`: nome da conversa (ou da automação), para o histórico dos cards do quadro. */
export async function toolsFor(projectId: string, actor: string): Promise<AgentTools> {
  return {
    treeUrl: await toolServerUrl(projectId, actor),
    mcp: await mcpStore.resolvedWhere((id) => projectSettings.allows(projectId, `mcp:${id}`))
  }
}
