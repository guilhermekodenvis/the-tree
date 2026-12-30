// Interface comum aos agentes. Cada um (Claude Code, Codex) ganha um
// adaptador que traduz a sua saída para AgentEvent.
import type { AgentEvent, AgentId, AgentSettings, QuestionAnswers } from '../../shared/types'

/** O que o agente recebe quando você fecha uma pergunta sem responder. */
export const UNANSWERED =
  'O usuário fechou a pergunta sem responder. Siga com a opção que achar melhor e diga qual escolheu.'
import type { ResolvedMcp } from '../mcp/store'

/** Imagem anexada: caminho da cópia guardada e o tipo (image/png...). */
export interface ImageInput {
  path: string
  mime: string
}

/**
 * Ferramentas de fora que o agente recebe ao iniciar, já filtradas pelo que o
 * projeto liberou (ver tools/agent-tools.ts).
 */
export interface AgentTools {
  /** Endereço do servidor de ferramentas do The Tree para este projeto; null = nenhuma. */
  treeUrl: string | null
  /**
   * MCPs cadastrados no The Tree e liberados no projeto, com os segredos já lidos.
   * Só existem em memória: vão para a configuração do agente e para mais nada.
   */
  mcp: ResolvedMcp[]
  /**
   * Execução com texto de fora (S15): só ler e escrever arquivos do projeto (agents/limited.ts),
   * sem as configurações, os MCPs nem as permissões do programa do agente.
   */
  limited?: true
}

export interface AgentAdapter {
  readonly id: AgentId

  /**
   * Inicia o agente na pasta do projeto. Com `resumeId`, retoma a conversa
   * anterior (o id vem de um evento 'resume-id' emitido antes). `settings` traz o
   * modelo e o esforço escolhidos na conversa; `tools`, as ferramentas liberadas.
   * `isOwnAttachment` diz se um arquivo foi anexado nesta conversa: só esses o agente lê sem
   * pedir, fora da pasta do projeto.
   */
  start(
    sessionId: string,
    cwd: string,
    emit: (event: AgentEvent) => void,
    resumeId: string | undefined,
    settings: AgentSettings,
    tools: AgentTools,
    isOwnAttachment?: (path: string) => boolean
  ): Promise<void>

  /** Troca o modelo e o esforço da sessão aberta; vale a partir da próxima mensagem. */
  configure(sessionId: string, settings: AgentSettings): Promise<void>

  /**
   * Envia uma mensagem do usuário para a sessão. `images` são anexos de imagem
   * que o agente deve "ver" (os caminhos de todos os anexos já vêm no texto). Termina
   * quando o agente recebeu; falha se ele não chegou a iniciar.
   */
  send(sessionId: string, message: string, images?: ImageInput[]): Promise<void>

  /** Responde a um pedido de autorização feito pelo agente. */
  respond(sessionId: string, requestId: string, allow: boolean): Promise<void>

  /**
   * Responde a uma pergunta com opções (evento 'question'). `null` = você fechou sem
   * responder; o agente segue com a melhor opção que achar.
   */
  answer(sessionId: string, requestId: string, answers: QuestionAnswers | null): Promise<void>

  /** Interrompe a resposta em andamento, mantendo a sessão aberta. */
  interrupt(sessionId: string): Promise<void>

  /** Encerra o processo da sessão. */
  stop(sessionId: string): Promise<void>
}
