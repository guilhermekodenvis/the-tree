// Tipos compartilhados entre o processo principal e a interface.
import type { TunnelState, WebhookContent, WebhookKey, WebhookState } from './webhook'
import type { NewsEntry, ProjectNews } from './news'
import type {
  Automation,
  AutomationRun,
  AutomationSites,
  AutomationSummary,
  WebSite,
  Connector,
  ConnectorInput,
  RunSummary
} from './automation'
import type { McpDraft, McpServerInfo, McpTestResult } from './mcp'
import type { Board, CardDelivery, ColumnRules } from './board'
import type { AgentCatalog } from './agents'
import type { AgentUsage } from './usage'
import type { ConversationActivity, PendingApproval } from './activity'
import type { SearchPage } from './search'
import type { SummaryEdit } from './summary'
import type { DiffLine } from './lines'
import type { AcceptResult, OffPower } from './integrity'
import type { ConversationTiming } from './timing'

// Este arquivo é o "contrato" do app: mudar aqui muda os dois lados.

/**
 * Agentes do app: Claude (Claude Code) e ChatGPT (Codex). O Gemini foi removido na
 * 1.2 (decisão do dono); conversas e passos antigos com ele ficam guardados, mas não
 * aparecem nem rodam.
 */
export type AgentId = 'claude' | 'codex'

/**
 * "Projeto" interno dos chats rápidos (menu lateral): conversas fora de qualquer
 * projeto, para tirar dúvidas ou tarefas rápidas. Não aparece na lista de projetos.
 */
export const QUICK_PROJECT_ID = '__quick'

/** Arquivo anexado a uma mensagem (copiado para a pasta de anexos do app). */
export interface Attachment {
  name: string
  /** Caminho completo da cópia guardada pelo app. */
  path: string
  mime: string
  size: number
  /** 'image': o agente recebe a imagem em si; 'file': recebe o caminho para ler. */
  kind: 'image' | 'file'
  /** Endereço para a tela mostrar a miniatura (tree-attachment://...). */
  url: string
}

/** Skill escolhida com "/" para uma mensagem (o nome serve para avisar se ela sumir). */
export type PickedSkill = Pick<Skill, 'id' | 'name' | 'description'>

/** O que está na caixa de mensagem de uma conversa e ainda não foi enviado. */
export interface ChatDraft {
  text: string
  skills: PickedSkill[]
  attachments: Attachment[]
}

/** Rascunho guardado, já sem o que sumiu do disco desde que você saiu da conversa. */
export interface StoredDraft {
  draft: ChatDraft
  missingSkills: PickedSkill[]
  missingAttachments: Attachment[]
}

/** Situação da atualização automática do app. */
export interface UpdateState {
  /** Versão instalada agora. */
  current: string
  /**
   * 'dev': modo de desenvolvimento (não atualiza); 'latest': já é a mais nova;
   * 'downloading': baixando `version`; 'ready': `version` baixada, falta reiniciar.
   */
  status: 'dev' | 'idle' | 'checking' | 'latest' | 'downloading' | 'ready' | 'error'
  version: string | null
  error: string | null
  /** Agentes com resposta em andamento: param se o app reiniciar. */
  working: number
  /** Guardando a cópia dos dados, antes de instalar. */
  saving: boolean
  /** A versão nova não entrou porque a cópia dos dados falhou; null = não falhou. */
  backupFailed: BackupFailure | null
}

export interface BackupFailure {
  /** Faltou espaço no disco. */
  space: boolean
  /** Quanto liberar, em GB, se o app souber. */
  missingGb: number | null
}

/** Uma cópia dos dados guardada antes de atualizar. */
export interface DataBackup {
  /** Versão do app que guardou. */
  version: string
  at: number
}

/** Conta de um agente, mostrada como conector. */
export type AccountId = 'claude' | 'codex'

export interface AccountStatus {
  id: AccountId
  connected: boolean
  /** Ex.: e-mail e plano da conta, ou "Chave de API salva". */
  detail: string | null
  /** Não foi possível conferir (ex.: o CLI não respondeu). */
  error?: string
}

/**
 * Conectores que viram ferramentas dos agentes (Claude e ChatGPT): ligados, aparecem
 * para o agente em qualquer conversa, chat rápido ou automação.
 */
export type ToolConnectorId = 'maps' | 'web'

export interface ToolConnectorStatus {
  id: ToolConnectorId
  connected: boolean
  /** Ex.: "Chave de API salva". */
  detail: string | null
}

/**
 * Situação do Navegador (conector 'web'): o Chrome do Windows. Por padrão os agentes abrem
 * sites sem conta nenhuma; com a autorização do dono, usam as contas em que ele entrou, num
 * perfil só do The Tree.
 */
export interface WebBrowserInfo {
  /** Navegador encontrado no computador ("Google Chrome" ou "Microsoft Edge"); null = nenhum. */
  browser: string | null
  /** 'visible' = janela aberta para o dono entrar nas contas; 'hidden' = em uso pelos agentes. */
  running: 'visible' | 'hidden' | null
  /** Sites com sessão aberta (ex.: "google.com"), vistos da última vez que o navegador fechou. */
  accounts: string[]
  /** Sites que os agentes podem abrir com as contas; vazio = qualquer site. */
  allowedSites: string[]
  /** O que está ligado: navegar sem as contas e com as contas. */
  modes: { public: boolean; accounts: boolean }
}

export interface Project {
  id: string
  /** Nome mostrado no app. Começa igual ao da pasta, mas pode ser trocado. */
  name: string
  /** Pasta do projeto no disco. */
  path: string
  /** Grupo do projeto; null = "Sem grupo". */
  groupId: string | null
}

/**
 * Ferramenta que um projeto pode liberar ou bloquear na aba Configurações: um
 * conector de ferramenta ('maps', 'browser'), as ferramentas do quadro de atividades
 * ('board') ou um MCP cadastrado ('mcp:<id>').
 */
export type ProjectToolKey =
  | ToolConnectorId
  | ProjectToolGroup
  /** Navegar sem as contas do dono; a chave 'web' é o uso das contas. */
  | 'web-public'
  /** Um agente pode criar outro já com o bypass ligado (não é um grupo de ferramentas). */
  | 'agents-bypass'
  | `mcp:${string}`

/**
 * Ferramentas para os agentes cuidarem do próprio projeto: o quadro (Atividades) e as
 * abas Agentes, Automações, Skills e Configurações (tools/board.ts e tools/project.ts).
 * 'agents-talk' = "Conversa entre agentes".
 */
export type ProjectToolGroup =
  | 'board'
  | 'agents'
  | 'agents-talk'
  | 'automations'
  | 'skills'
  | 'settings'

/** Parte de um projeto que um agente mudou (a tela recarrega só ela). */
export interface ProjectChange {
  projectId: string
  /** 'project' = nome ou grupo do projeto. */
  area: 'agents' | 'skills' | 'settings' | 'project'
}

/**
 * Configurações de um projeto (aba Configurações). Guardam só o que foi mudado:
 * o que não está aqui segue o padrão, para nada que já funcionava parar.
 */
export interface ProjectSettings {
  /**
   * Modelo e esforço das conversas novas do projeto, por agente. Ausente = o padrão
   * do agente (shared/agents.ts). As conversas que já existem não mudam.
   */
  defaults: Partial<Record<AgentId, Partial<AgentSettings>>>
  /**
   * Ferramentas bloqueadas (false) ou liberadas (true) no projeto. Ausente = liberada:
   * tudo que está ligado no app vale no projeto.
   */
  tools: Partial<Record<ProjectToolKey, boolean>>
  /**
   * Portas de localhost que o navegador sem as contas pode abrir, para os agentes verem o
   * site que estão construindo. Só o dono muda.
   */
  localPorts: number[]
}

/** Grupo de projetos, só para organizar a tela de projetos. */
export interface ProjectGroup {
  id: string
  name: string
}

/** Projetos e grupos, cada lista na ordem escolhida. */
export interface ProjectsData {
  projects: Project[]
  groups: ProjectGroup[]
}

/**
 * Skill: instruções que o agente segue para fazer um tipo de tarefa. É uma pasta
 * com SKILL.md ou um arquivo .md solto; o app só guarda onde ela está.
 */
export interface Skill {
  id: string
  /** Do cabeçalho do SKILL.md (name); sem ele, o nome da pasta ou do arquivo. */
  name: string
  description: string
  /** Pasta da skill (com SKILL.md) ou o arquivo .md. */
  path: string
  /** null = global (vale em todos os projetos); senão, o projeto dono. */
  projectId: string | null
  /** O arquivo não está mais no disco. */
  missing: boolean
  /** Um agente escreveu o arquivo (ferramenta skill_create). */
  byAgent?: boolean
  /** Desligada até o dono conferir (S21). */
  held?: boolean
}

/** O que se edita de uma skill no estúdio. O arquivo e a pasta quem escolhe é o app. */
export interface SkillDraft {
  name: string
  description: string
  /** As instruções, sem o cabeçalho do arquivo. */
  text: string
}

/** Texto máximo de uma skill, em caracteres. Passou disto, o agente não recebe o resto. */
export const SKILL_MAX = 200_000

/** Quem segue uma skill: o dono vê antes de gravar uma mudança nela. */
export interface SkillUsage {
  projects: number
  agents: { name: string; project: string; bypass: boolean }[]
  automations: { name: string; project: string }[]
}

/** O antes e depois do arquivo da skill, com o que não se vê escrito por extenso. */
export interface SkillPreview {
  /** O arquivo como estava ao montar este antes e depois ('' = skill nova). */
  seen: string
  lines: DiffLine[]
  /** Quantos caracteres escondidos ficam no arquivo. */
  hidden: number
  usage: SkillUsage
}

export interface OpenSkill {
  draft: SkillDraft
  projectId: string | null
  /** Outros arquivos na pasta da skill, que o estúdio não muda. */
  others: number
}

/** Uma fala da conversa do estúdio. */
export interface StudioLine {
  who: 'owner' | 'ai'
  text: string
}

/** Skills da aba Skills de um projeto. */
export interface ProjectSkills {
  /** Locais: só deste projeto. */
  own: Skill[]
  /** Globais que você trouxe para este projeto. */
  imported: Skill[]
}

export type SessionStatus = 'idle' | 'running' | 'waiting' | 'error'

/** Processo ativo de um agente, atendendo uma conversa. */
export interface AgentSession {
  id: string
  projectId: string
  conversationId: string
  agent: AgentId
  status: SessionStatus
}

/** Uma conversa com um agente, dentro de um projeto. Um projeto pode ter várias. */
export interface Conversation {
  id: string
  projectId: string
  agent: AgentId
  name: string
  /** Bypass: os pedidos de autorização são aprovados sozinhos, sem perguntar. */
  bypass: boolean
  /** CEO do projeto (no máximo um): age sobre outros agentes sem pedir. Só o dono marca. */
  ceo: boolean
  /** Modelo e esforço escolhidos (já com os padrões do agente aplicados). */
  settings: AgentSettings
  /** Ajustes fixos (skills fixas, instruções, resumo automático). */
  preset: ConversationPreset
}

/**
 * Ajustes fixos de uma conversa (painel ao lado do chat, aba Configurações). Valem
 * para toda mensagem enviada nela.
 */
export interface ConversationPreset {
  /** Skills que valem em toda a conversa (ids), além das escolhidas com "/". */
  skills: string[]
  /** Instruções que valem em toda a conversa (ex.: "responda sempre em tópicos"). */
  instructions: string
  /** Atualizar o "Resumo em tempo real" sozinho depois de cada resposta. */
  autoSummary: boolean
}

export const DEFAULT_PRESET: ConversationPreset = { skills: [], instructions: '', autoSummary: true }

/** Quantos agentes cabem numa equipe pronta. */
export const TEAM_MAX = 15

/** Agente guardado numa equipe pronta (S28). Nunca tem bypass, marca de CEO, chave nem conversa. */
export interface TeamMember {
  name: string
  agent: AgentId
  model: string | null
  effort: string | null
  instructions: string
  /** O nome fica guardado para avisar quando a skill não existir no outro projeto. */
  skills: { id: string; name: string }[]
}

export interface Team {
  id: string
  name: string
  members: TeamMember[]
}

/** Agente do projeto na janela "Salvar esta equipe". */
export interface TeamDraftMember {
  conversationId: string
  name: string
  agent: AgentId
  /** Já sem os caracteres escondidos, que não vão para o modelo. */
  instructions: string
  hidden: number
  /** Com os escondidos escritos por extenso; null = não há nenhum. */
  marked: string | null
}

/** Como cada agente da equipe entraria no projeto. */
export interface TeamPlanMember {
  name: string
  /** Diferente de `name` quando já existe um igual no projeto. */
  newName: string
  agent: AgentId
  model: string | null
  effort: string | null
  instructions: string
  skills: string[]
  missingSkills: string[]
  modelGone: boolean
}

/** "Resumo em tempo real" da conversa, como a tela mostra. */
export interface ConversationSummary {
  /** Markdown. Vazio = ainda não há resumo. */
  text: string
  /** Última vez que o texto mudou (pela IA ou por você); null = nunca. */
  updatedAt: number | null
  /** A IA está reescrevendo o resumo agora. */
  updating: boolean
  /** Erro da última tentativa de atualizar (some na próxima que der certo). */
  error: string | null
}

/** Modelo e nível de esforço de uma conversa. null = o agente não oferece a escolha. */
export interface AgentSettings {
  model: string | null
  effort: string | null
}

/**
 * Pergunta que o agente faz a você com opções (AskUserQuestion do Claude,
 * request_user_input do Codex). Aparece na conversa como um cartão.
 */
export interface AgentQuestion {
  /** Chave da resposta (no Claude, o próprio texto da pergunta; no Codex, um id). */
  id: string
  /** Etiqueta curta (ex.: "Banco de dados"). */
  header: string
  question: string
  options: { label: string; description: string }[]
  /** Pode marcar mais de uma opção. */
  multiSelect: boolean
  /** Aceita uma resposta escrita além das opções ("Outra"). */
  allowOther: boolean
  /** Resposta sensível (ex.: senha): não fica guardada no histórico. */
  secret: boolean
}

/** Respostas por pergunta (id → opções marcadas e/ou o texto escrito). */
export type QuestionAnswers = Record<string, string[]>

/**
 * O que você marcou e escreveu num cartão de pergunta antes de responder, por pergunta.
 * Perguntas sensíveis (`secret`) nunca entram aqui.
 */
export type QuestionPartial = Record<string, { picked: string[]; other: string }>

export type QuestionState = 'pending' | 'answered' | 'dismissed' | 'cancelled'

/** O que um agente emite enquanto trabalha. */
export type AgentEvent =
  /** Pedaço de texto da resposta. Pedaços com a mesma `key` formam um mesmo bloco. */
  | { type: 'text'; sessionId: string; key: string; text: string }
  /** O agente usou uma ferramenta (ler arquivo, rodar comando...). O mesmo id atualiza a linha. */
  | { type: 'tool'; sessionId: string; id: string; name: string; detail: string }
  /** O agente pede autorização para uma ação; responda com agents.respond. */
  | {
      type: 'permission'
      sessionId: string
      requestId: string
      title: string
      detail: string
      /** Só o dono responde: o bypass da conversa não aprova (ver AgentManager.askOwner). */
      ownerOnly?: true
      more?: LongText[]
      /** O cartão oferece "Permitir as próximas 5" (só no envio de um agente a outro). */
      offersNext?: true
    }
  /**
   * Um pedido de autorização (ou uma pergunta) deixou de valer sem resposta (ex.: o
   * turno foi cancelado). `partial`: o que já estava preenchido na pergunta.
   */
  | {
      type: 'permission-cancelled'
      sessionId: string
      requestId: string
      partial?: QuestionPartial
    }
  /** O agente fez uma pergunta com opções; responda com agents.answer. */
  | { type: 'question'; sessionId: string; requestId: string; questions: AgentQuestion[] }
  /** A pergunta foi respondida ou fechada sem resposta. */
  | {
      type: 'question-resolved'
      sessionId: string
      requestId: string
      state: QuestionState
      answers: QuestionAnswers | null
    }
  /** Um pedido de autorização foi respondido sem você (bypass ligado). */
  | { type: 'permission-resolved'; sessionId: string; requestId: string; state: PermissionState }
  /** Aviso neutro na conversa (ex.: "Resposta interrompida."). */
  | { type: 'note'; sessionId: string; message: string }
  | { type: 'status'; sessionId: string; status: SessionStatus }
  /** `limit`: parou porque o limite de uso acabou, e quando renova (null = não se sabe). */
  | { type: 'error'; sessionId: string; message: string; limit?: { resetsAt: number | null } }
  /** O agente resumiu o começo da conversa: o que o app mandou antes pode ter se perdido. */
  | { type: 'compacted'; sessionId: string }
  /** Identificador que o agente usa para retomar esta conversa depois. Não aparece na tela. */
  | { type: 'resume-id'; sessionId: string; resumeId: string }

/** 'auto': aprovado sozinho porque o bypass da conversa estava ligado. */
/** 'allowed-next': permitiu esta e as próximas 4 deste agente para o mesmo destino (S26). */
export type PermissionState = 'pending' | 'allowed' | 'allowed-next' | 'denied' | 'cancelled' | 'auto'

/** Um item da conversa como aparece na tela (e como fica salvo no histórico). */
export type ChatItem =
  /** `skills`: nomes das skills usadas nesta mensagem. */
  | {
      kind: 'user'
      id: string
      /** Quando entrou na conversa. Ausente = de antes da 0.1.8. Ainda não aparece na tela. */
      at?: number
      text: string
      /** Outro agente do projeto escreveu, não o dono. Só o processo principal marca. */
      from?: MessageAuthor
      /** O The Tree pediu para continuar depois do limite (S22): qual tentativa. Não é do dono. */
      byApp?: { n: number }
      /** Novidades dos outros agentes que foram junto (só na mensagem do dono ao CEO). */
      news?: NewsEntry[]
      skills?: string[]
      attachments?: Attachment[]
      /**
       * Ainda não chegou ao agente: 'sending' = a caminho; 'failed' = "Não enviada", com
       * "Tentar de novo" e "Editar". `skills` traz os ids, para enviar de novo.
       */
      unsent?: { state: 'sending' | 'failed'; skills: PickedSkill[] }
    }
  /** `at`, aqui e abaixo: quando começou a aparecer (ver a mensagem do dono). */
  | { kind: 'assistant'; id: string; at?: number; text: string }
  | { kind: 'tool'; id: string; name: string; detail: string }
  | {
      kind: 'permission'
      id: string
      at?: number
      title: string
      detail: string
      state: PermissionState
      /** Só o dono responde: o bypass não aprova. */
      ownerOnly?: true
      /** Textos longos do pedido, recolhidos no cartão com "Ver tudo". */
      more?: LongText[]
      /** Tem o botão "Permitir as próximas 5" (S26). */
      offersNext?: true
    }
  /** Pergunta com opções. `answers` guarda o que você respondeu (sensíveis viram •••). */
  | {
      kind: 'question'
      id: string
      at?: number
      questions: AgentQuestion[]
      state: QuestionState
      answers?: QuestionAnswers
      /** Cancelada antes da resposta: o que estava preenchido, para você poder copiar. */
      partial?: QuestionPartial
    }
  /** Aviso neutro. `changes`: o que um agente mudou na conversa ("Ver o que mudou"). */
  | { kind: 'note'; id: string; at?: number; text: string; changes?: NoteChange[] }
  | { kind: 'error'; id: string; at?: number; text: string }

/**
 * Como a conversa está agora. Vem do processo principal: a resposta pode ter sido pedida pelo
 * app (outro agente mandou a mensagem), com a conversa aberta na tela ou não.
 */
export interface ConversationLive {
  /** Sessão do agente; null = nenhuma aberta (a próxima mensagem inicia). */
  sessionId: string | null
  status: SessionStatus
  /** O agente está iniciando para receber a mensagem. */
  starting: boolean
  /** Por que a última mensagem não chegou ao agente. */
  error: string | null
  /** "Em espera": vão uma de cada vez, em ordem, quando o agente terminar. */
  waiting: WaitingMessage[]
  /** Por que a espera está parada (aí só "Enviar agora" a faz andar); null = anda sozinha. */
  paused: string | null
  /** Envios que o dono já liberou deste agente para outros, com quantos faltam (S26). */
  passes: SendPass[]
  /** Chave "Continuar quando o limite renovar" (S22). Só o dono a muda, na tela. */
  continueOnLimit: boolean
  /** O limite acabou no meio de uma resposta; null = nada marcado. */
  resume: LimitResumeState | null
}

/**
 * 'offer': dá para continuar sozinho, se o dono quiser. 'scheduled': marcado para `at`. 'ask':
 * a hora passou e o app pergunta (estava fechado, os agentes chegaram ao limite de mensagens
 * sem o dono, ou não deu para continuar).
 */
export type LimitResumeState =
  | { state: 'offer' | 'scheduled'; at: number }
  | { state: 'ask'; at: number; why: 'closed' | 'turns' | 'failed' }

/** "Permitir as próximas 5": quantas mensagens ainda saem sem cartão, e para quem. */
export interface SendPass {
  to: string
  name: string
  left: number
}

/** Agente que escreveu uma mensagem para outro. O nome é o daquele momento. */
export interface MessageAuthor {
  id: string
  name: string
  /** Veio por um card do quadro (S23). Sem `id` quando foi o dono que o moveu. */
  card?: CardDelivery
}

/** Mensagem esperando o agente terminar. Sem `from`, é do dono. */
export interface WaitingMessage extends ChatDraft {
  id: string
  from?: MessageAuthor
  /** Do próprio app (S22): ver ChatItem. */
  byApp?: { n: number }
}

/** O que mudou numa conversa. */
export type ConversationChange =
  | { kind: 'event'; event: AgentEvent }
  /** Item novo, ou um que já estava lá e mudou (o mesmo id). */
  | { kind: 'item'; item: ChatItem }
  | { kind: 'live'; live: ConversationLive }

/** `seq` cresce a cada mudança: é o que liga as mudanças ao retrato (ConversationSnapshot). */
export interface ConversationUpdate {
  seq: number
  conversationId: string
  change: ConversationChange
}

/** A conversa inteira num instante; as mudanças com `seq` maior vêm depois dela. */
export interface ConversationSnapshot {
  seq: number
  items: ChatItem[]
  live: ConversationLive
}

/** Um texto longo de um cartão (o de uma skill), que começa recolhido. */
export interface LongText {
  label: string
  text: string
}

/** Um campo que mudou, como o dono lê. Vazio = "Nenhuma". */
export interface NoteChange {
  label: string
  /** Ausente = não é uma mudança, só o que ficou (o código de uma automação). */
  before?: string
  after: string
}

/** Conversa como fica salva no disco. */
export interface ConversationRecord {
  id: string
  agent: AgentId
  name: string
  items: ChatItem[]
  /** Usado para o agente retomar a conversa com a memória do que já foi dito. */
  resumeId?: string
  /** Bypass ligado (ver Conversation.bypass). Ausente em conversas antigas = desligado. */
  bypass?: boolean
  /** CEO do projeto (ver Conversation.ceo). */
  ceo?: boolean
  /** Última vez que o agente disse algo. Ausente em conversas antigas. */
  answeredAt?: number
  /**
   * Só no CEO: quando foi o último relato das outras conversas e até onde ele contava cada
   * uma (ver agents/news.ts). Ausente = nunca recebeu um desde que foi marcado. `told` é o
   * resumo de cada uma como ele o recebeu (ausente em relatos de antes da 0.1.8).
   */
  briefed?: { at: number; seen: Record<string, string>; told?: Record<string, string> }
  /** Instruções e skills fixas que o agente já recebeu (id e nome): ver agents/fixed.ts. */
  fixedSent?: { instructions: boolean; skills: Record<string, string> }
  /** Mensagens em espera (ver ConversationLive.waiting). */
  waiting?: WaitingMessage[]
  /** Modelo e esforço escolhidos. Ausente em conversas antigas = padrão do agente. */
  settings?: Partial<AgentSettings>
  /** Ajustes fixos. Ausente = DEFAULT_PRESET. */
  preset?: Partial<ConversationPreset>
  /**
   * Resumo em tempo real. `generated` é o último texto que a IA escreveu: comparando
   * com `text`, a próxima atualização sabe o que você mudou à mão.
   */
  summary?: {
    text: string
    generated: string
    updatedAt: number | null
    /** Última resposta do agente que o texto já conta (id do item). Ausente nos antigos. */
    covers?: string
  }
  createdAt: number
  updatedAt: number
}

export interface FileEntry {
  name: string
  /** Caminho relativo à pasta do projeto, com "/" como separador. */
  path: string
  isDirectory: boolean
}

/** Resultado de abrir um arquivo: só texto de tamanho razoável é carregado. */
export type FileContent =
  | { kind: 'text'; content: string }
  | { kind: 'binary'; size: number }
  | { kind: 'too-large'; size: number }

/** Mudanças no disco dentro de um projeto observado. Caminhos relativos ao projeto. */
export interface FilesChanged {
  projectId: string
  /** Pastas cujo conteúdo mudou ('' é a raiz). */
  dirs: string[]
  /** Arquivos ou pastas que foram criados, alterados ou apagados. */
  paths: string[]
  /** Verdadeiro quando houve mudanças demais para listar: recarregue tudo. */
  all: boolean
}

/** API que a interface enxerga em `window.api` (implementada no preload). */
export interface TreeApi {
  projects: {
    list(): Promise<ProjectsData>
    /**
     * Abre o seletor de pastas do sistema e adiciona a pasta escolhida ao grupo
     * indicado (null = "Sem grupo"). Devolve null se o usuário cancelar.
     */
    pick(groupId: string | null): Promise<Project | null>
    add(path: string, groupId?: string | null): Promise<Project>
    remove(id: string): Promise<void>
    /** Troca o nome mostrado no app; a pasta no disco não muda. */
    rename(id: string, name: string): Promise<void>
    /** Põe o projeto em outro grupo (null = "Sem grupo"). */
    move(id: string, groupId: string | null): Promise<void>
    /** Abre a pasta do projeto no Explorer. */
    openFolder(id: string): Promise<void>
    /** Configurações do projeto (aba Configurações), já com os padrões aplicados. */
    getSettings(id: string): Promise<ProjectSettings>
    /**
     * Grava as configurações do projeto. Valores desconhecidos (modelo fora da lista,
     * ferramenta que não existe) são descartados. Devolve o que ficou valendo.
     */
    saveSettings(id: string, settings: ProjectSettings): Promise<ProjectSettings>
    /**
     * Um agente mudou algo do projeto pelas ferramentas dele (conversas, skills,
     * configurações, nome/grupo): a tela recarrega essa parte.
     */
    onChanged(listener: (change: ProjectChange) => void): () => void
  }
  groups: {
    /** Sem nome, cria "Novo grupo" (numerado se já existir). */
    create(name?: string): Promise<ProjectGroup>
    rename(id: string, name: string): Promise<void>
    /** Apaga o grupo; os projetos dele vão para "Sem grupo". */
    remove(id: string): Promise<void>
    reorder(ids: string[]): Promise<void>
  }
  files: {
    // Os caminhos são sempre relativos à pasta do projeto ('' é a raiz).
    list(projectId: string, dir: string): Promise<FileEntry[]>
    read(projectId: string, path: string): Promise<FileContent>
    write(projectId: string, path: string, content: string): Promise<void>
    /** Passa a avisar (onChanged) sobre mudanças no disco deste projeto. */
    watch(projectId: string): Promise<void>
    unwatch(projectId: string): Promise<void>
    onChanged(listener: (change: FilesChanged) => void): () => void
    /**
     * Lê um arquivo .md/.mdx citado numa conversa (pode estar fora do projeto).
     * Caminho relativo vale a partir de `base` (arquivo aberto) ou do projeto.
     */
    readMarkdown(
      projectId: string,
      path: string,
      base?: string
    ): Promise<{ path: string; content: string }>
  }
  skills: {
    /** Skills globais, por nome. */
    listGlobal(): Promise<Skill[]>
    /** Skills locais e globais importadas do projeto. */
    listProject(projectId: string): Promise<ProjectSkills>
    /** O que uma conversa do projeto pode usar: locais, importadas e as demais globais. */
    available(projectId: string): Promise<Skill[]>
    /**
     * Abre o seletor do Windows (pasta ou arquivo) e adiciona o que foi escolhido,
     * como global (projectId null) ou local do projeto. Devolve [] se cancelar.
     * Uma pasta com várias subpastas de skill adiciona todas.
     */
    pick(kind: 'folder' | 'file', projectId: string | null): Promise<Skill[]>
    /** Adiciona a partir de um caminho já conhecido (mesmas regras do pick). */
    add(path: string, projectId: string | null): Promise<Skill[]>
    /** Tira a skill do app; o arquivo no disco não é apagado. */
    remove(id: string): Promise<void>
    /** Traz uma skill global para a aba Skills do projeto. */
    importToProject(projectId: string, skillId: string): Promise<void>
    removeFromProject(projectId: string, skillId: string): Promise<void>
  }
  /** Equipe pronta (regra S28): só o dono, na tela. */
  teams: {
    list(): Promise<Team[]>
    draft(projectId: string): Promise<TeamDraftMember[]>
    save(
      projectId: string,
      name: string,
      picked: { conversationId: string; instructions: string }[]
    ): Promise<Team>
    remove(teamId: string): Promise<void>
    /** `picked`: quais serão criados (null = todos), para o número dos nomes repetidos. */
    plan(projectId: string, teamId: string, picked: number[] | null): Promise<TeamPlanMember[]>
    /** Cria um agente da equipe, parado. A tela chama um por um, para contar. */
    create(projectId: string, teamId: string, index: number): Promise<Conversation>
  }
  /** Estúdio de skills (regra S24): a IA só propõe texto; quem grava é o dono, na tela. */
  studio: {
    open(skillId: string): Promise<OpenSkill>
    /** A IA responde na conversa e, se for o caso, propõe um texto (`draft`). */
    propose(draft: SkillDraft, talk: StudioLine[]): Promise<{ reply: string; draft: SkillDraft | null }>
    /** Responde a um pedido de exemplo seguindo o texto da tela, sem nenhuma ferramenta. */
    test(draft: SkillDraft, request: string): Promise<string>
    /** Interrompe a IA (a proposta ou o teste). */
    stop(): Promise<void>
    /** `skillId` null = skill nova. */
    preview(skillId: string | null, draft: SkillDraft): Promise<SkillPreview>
    /** Grava o que o dono viu. Se o arquivo mudou desde `seen`, não grava e devolve o novo. */
    save(
      skillId: string | null,
      projectId: string | null,
      draft: SkillDraft,
      seen: string
    ): Promise<{ saved: Skill } | { changed: SkillPreview }>
  }
  system: {
    /** Abre a pasta do arquivo no Explorer, com ele selecionado. */
    showInFolder(path: string): Promise<void>
    /** Cor de destaque do Windows ("#rrggbb"); null se ele não informa. */
    accent(): Promise<string | null>
    onAccent(listener: (color: string | null) => void): () => void
  }
  updates: {
    state(): Promise<UpdateState>
    /** Confere agora se há versão nova. */
    check(): Promise<void>
    /** Reinicia o app instalando a versão baixada. */
    /** `withoutBackup`: sem a cópia dos dados. Só depois de ela falhar, e só o dono, na faixa. */
    install(withoutBackup?: boolean): Promise<void>
    onChange(listener: (state: UpdateState) => void): () => void
  }
  backups: {
    /** As cópias dos dados, da mais nova para a mais antiga. */
    list(): Promise<DataBackup[]>
    openFolder(): Promise<void>
    /** "Ver as cópias dos dados", no menu do ícone. */
    onOpen(listener: () => void): () => void
  }
  activity: {
    // Sinais das conversas: trabalhando, aguardando você, resposta nova, parou com erro.
    list(): Promise<ConversationActivity[]>
    onChange(listener: (list: ConversationActivity[]) => void): () => void
    /** A conversa que está na tela agora (null = outra tela): o que ela tinha de novo some. */
    viewing(conversationId: string | null): Promise<void>
    /** Você clicou num aviso do Windows sobre uma conversa. */
    onOpen(listener: (target: { projectId: string; conversationId: string }) => void): () => void
  }
  timing: {
    // Tempo da resposta em andamento (ou da última, desde que o app abriu) de cada conversa.
    list(): Promise<ConversationTiming[]>
    /** Minutos que a próxima resposta deve levar; null = poucas respostas para comparar. */
    guess(projectId: string, conversationId: string): Promise<number | null>
    onChange(listener: (list: ConversationTiming[]) => void): () => void
  }
  usage: {
    /** Quanto do limite de cada conta já foi usado (última leitura; não gasta limite). */
    get(): Promise<AgentUsage[]>
    onChange(listener: (list: AgentUsage[]) => void): () => void
  }
  attachments: {
    /** Guarda uma imagem colada ou um arquivo arrastado. */
    save(name: string, bytes: Uint8Array): Promise<Attachment>
    /** Abre o seletor do Windows; devolve [] se cancelar. */
    pick(): Promise<Attachment[]>
  }
  accounts: {
    /** Situação das contas do Claude e do ChatGPT. */
    status(): Promise<AccountStatus[]>
    /** Login oficial no navegador (Claude e ChatGPT). Termina quando o login acaba. */
    login(id: AccountId): Promise<AccountStatus>
    /** Sai da conta. No Claude e no ChatGPT, vale para o computador inteiro. */
    logout(id: AccountId): Promise<AccountStatus>
    /** Link do login, para o caso de o navegador não abrir sozinho. */
    onLoginLink(listener: (link: { id: AccountId; url: string }) => void): () => void
  }
  connectors: {
    list(): Promise<Connector[]>
    /** Cria (sem id) ou altera. Sem senha, a senha salva continua. */
    save(input: ConnectorInput): Promise<Connector>
    remove(id: string): Promise<void>
    /** Envia um e-mail de teste para o próprio endereço; devolve o endereço. */
    test(id: string): Promise<string>
    /** Situação do Google Maps e do Navegador. */
    tools(): Promise<ToolConnectorStatus[]>
    /** Liga um conector de ferramenta. O Google Maps exige a chave na primeira vez. */
    connectTool(id: ToolConnectorId, key?: string): Promise<ToolConnectorStatus>
    disconnectTool(id: ToolConnectorId): Promise<ToolConnectorStatus>
    /** Faz um uso de teste; devolve o que deu certo, em português. */
    testTool(id: ToolConnectorId): Promise<string>
  }
  webBrowser: {
    // Navegador. A senha nunca passa pelo app: o dono entra nas contas
    // na janela do próprio Chrome, e a tela só fica sabendo em quais sites há sessão.
    info(): Promise<WebBrowserInfo>
    /** Abre a janela do Chrome (perfil do The Tree) para o dono entrar nas contas. */
    openLogin(): Promise<WebBrowserInfo>
    /** Apaga o perfil inteiro: sai de todas as contas e fecha as abas dos agentes. */
    signOutAll(): Promise<WebBrowserInfo>
    /** Sites que os agentes podem abrir com as contas (ex.: "google.com"); vazio = qualquer. */
    setAllowedSites(sites: string[]): Promise<WebBrowserInfo>
    /** Liga ou desliga navegar sem as contas e com as contas. */
    setModes(modes: { public: boolean; accounts: boolean }): Promise<WebBrowserInfo>
    /** A janela abriu ou fechou, ou as contas mudaram. */
    onChanged(listener: (info: WebBrowserInfo) => void): () => void
    /** Sites que o dono liberou com as contas nesta conversa. Zera quando ela é fechada. */
    sites(conversationId: string): Promise<WebSite[]>
    /** Retira o site: vale já para o próximo clique. */
    removeSite(conversationId: string, host: string): Promise<WebSite[]>
    /** Os sites liberados em alguma conversa mudaram. */
    onSites(listener: () => void): () => void
  }
  integrity: {
    // Conferência do que dá poder (S21). Só a tela decide; nenhuma ferramenta chega aqui.
    /** Tudo o que está desligado até o dono conferir. */
    list(): Promise<OffPower[]>
    /** Aceita o item como o dono está vendo (`print`); se mudou de novo, nada é aceito. */
    accept(key: string, print: string): Promise<AcceptResult>
    /** Deixa desligado e tira da faixa. */
    keepOff(key: string, print: string): Promise<void>
    /** Texto de uma skill desligada, inteiro, com caracteres escondidos à mostra. */
    skillText(key: string): Promise<string>
    onChanged(listener: () => void): () => void
  }
  boards: {
    // Quadro de atividades do projeto (aba Atividades). Toda ação devolve o quadro
    // inteiro como ficou. Chats rápidos não têm quadro.
    /** O quadro do projeto; sem quadro ainda, o padrão (A fazer, Fazendo, Testes, Concluído). */
    get(projectId: string): Promise<Board>
    addColumn(projectId: string, name: string): Promise<Board>
    renameColumn(projectId: string, columnId: string, name: string): Promise<Board>
    /** Põe a coluna na posição `toIndex` (0 = primeira). */
    moveColumn(projectId: string, columnId: string, toIndex: number): Promise<Board>
    /** Exclui a coluna; com cards, `moveCardsTo` é a coluna para onde eles vão. */
    removeColumn(projectId: string, columnId: string, moveCardsTo: string | null): Promise<Board>
    /** Cria um card no fim da coluna. */
    addCard(projectId: string, columnId: string, title: string): Promise<Board>
    /** `rewritten`: o dono apagou o campo inteiro antes de escrever; só assim o texto passa a ser dele. */
    updateCard(
      projectId: string,
      cardId: string,
      change: { title?: string; description?: string; rewritten?: boolean }
    ): Promise<Board>
    /** Põe o card na posição `toIndex` da coluna (mesma coluna = só reordena). */
    moveCard(projectId: string, cardId: string, columnId: string, toIndex: number): Promise<Board>
    removeCard(projectId: string, cardId: string): Promise<Board>
    /** Liga, troca ou desliga as regras da coluna (tudo null = sem regra). */
    setRules(projectId: string, columnId: string, rules: ColumnRules): Promise<Board>
    /** O quadro mudou sem ser pela tela (automação ou agente). */
    onChanged(listener: (projectId: string) => void): () => void
    /** Clique num aviso do Windows sobre um card: abrir este card. */
    onOpen(listener: (target: { projectId: string; cardId: string }) => void): () => void
  }
  mcp: {
    /** MCPs cadastrados no The Tree. Valores secretos nunca vêm: só se estão guardados. */
    list(): Promise<McpServerInfo[]>
    /**
     * Cria (sem id) ou altera um MCP. Secreto vazio que já estava guardado continua
     * guardado. Vale para as próximas conversas.
     */
    save(draft: McpDraft): Promise<McpServerInfo>
    /** Tira o MCP do app e apaga os segredos dele; nada é desinstalado do computador. */
    remove(id: string): Promise<void>
    /** Conecta ao MCP e lista as ferramentas. Erros vêm explicados em português. */
    test(id: string): Promise<McpTestResult>
  }
  /** Chamadas de fora (S15). Só a tela chega aqui; a chave aparece uma vez, ao ser criada. */
  webhook: {
    state(automationId: string): Promise<WebhookState>
    /** O conteúdo inteiro, para ler antes de ligar ou de confirmar. */
    content(automationId: string): Promise<WebhookContent>
    /** `print` é o do conteúdo que o dono leu. */
    turnOn(automationId: string, print: string): Promise<WebhookKey>
    confirm(automationId: string, print: string): Promise<void>
    swapKey(automationId: string): Promise<WebhookKey>
    turnOff(automationId: string): Promise<void>
    tunnel(): Promise<TunnelState>
    setTunnel(address: string, file: string): Promise<void>
    removeTunnel(): Promise<void>
    /** Escolher o arquivo do túnel; null = cancelou. O app não o abre. */
    pickFile(): Promise<string | null>
    onChanged(listener: () => void): () => void
  }
  automations: {
    list(projectId: string): Promise<AutomationSummary[]>
    /** Execuções que falharam ou aguardam você e ainda não foram vistas. */
    unseen(projectId: string): Promise<number>
    /** Aprovações que esperam o dono, em todos os projetos. */
    waiting(): Promise<PendingApproval[]>
    create(projectId: string, name?: string): Promise<Automation>
    save(automation: Automation): Promise<AutomationSummary>
    /** Sites em que os agentes da automação usam as contas do dono; `save` não mexe nisso. */
    setWebSites(id: string, sites: WebSite[]): Promise<AutomationSites>
    /** Os sites marcados e, se estão suspensos, o que mudou. */
    webSites(id: string): Promise<AutomationSites>
    /** O dono viu o que mudou: os sites voltam a valer. `print` é o do conteúdo que ele viu. */
    confirmWebSites(id: string, print: string): Promise<AutomationSites>
    remove(id: string): Promise<void>
    /** "Rodar agora", com orientação opcional: devolve o id da execução (pode ficar na fila). */
    run(id: string, guidance?: string): Promise<string>
    runs(id: string): Promise<RunSummary[]>
    getRun(id: string, runId: string): Promise<AutomationRun>
    markSeen(id: string, runId: string): Promise<void>
    cancel(id: string, runId: string): Promise<void>
    /** Aprova (continua) ou rejeita (roda o ramo "Rejeitado" ou encerra), com motivo opcional. */
    decide(id: string, runId: string, approve: boolean, reason?: string): Promise<void>
    /** Algo mudou nas automações do projeto (devolve a função para parar de ouvir). */
    onChanged(listener: (projectId: string) => void): () => void
    /** Clique num aviso do Windows: abrir esta execução. */
    onOpen(
      listener: (target: { projectId: string; automationId: string; runId: string }) => void
    ): () => void
  }
  conversations: {
    /** Conversas do projeto, na ordem escolhida. Não inicia nenhum processo. */
    list(projectId: string): Promise<Conversation[]>
    /** Procura no nome e no texto das conversas de um projeto (só para a tela). */
    search(projectId: string, term: string): Promise<SearchPage>
    /** A conversa como está agora: histórico e o que o agente dela está fazendo. */
    open(projectId: string, conversationId: string): Promise<ConversationSnapshot>
    /**
     * Mudou algo numa conversa: resposta chegando, nota do app, agente iniciando. Vem de
     * todas, também das que a tela não abriu nem iniciou.
     */
    onUpdate(listener: (update: ConversationUpdate) => void): () => void
    /**
     * Grava a mensagem na conversa e a leva ao agente, iniciando-o se preciso. Falha se ela
     * não chegou a ele; aí fica na conversa como "Não enviada". O mesmo id de uma não
     * enviada a põe de novo a caminho, sem duplicar. Com o agente trabalhando, a mensagem
     * nova fica em espera ('waiting') e vai quando ele terminar. 'full': não cabe mais
     * nenhuma em espera; nada foi gravado, e a mensagem volta para a caixa.
     */
    send(
      projectId: string,
      conversationId: string,
      messageId: string,
      message: ChatDraft
    ): Promise<'delivered' | 'waiting' | 'full'>
    /** Manda já uma mensagem em espera; as outras seguem quando o agente terminar. */
    sendWaiting(projectId: string, conversationId: string, messageId: string): Promise<void>
    /** Tira uma mensagem da espera, sem enviar. false = ela já tinha ido para o agente. */
    cancelWaiting(projectId: string, conversationId: string, messageId: string): Promise<boolean>
    /** Liga ou desliga "Continuar quando o limite renovar" nesta conversa. */
    setContinueOnLimit(projectId: string, conversationId: string, on: boolean): Promise<void>
    /** "Continuar" (o app perguntou) ou desistir da retomada marcada. */
    answerResume(projectId: string, conversationId: string, go: boolean): Promise<void>
    /** Cancela o "Permitir as próximas 5" desta conversa para outra. */
    cancelPass(projectId: string, conversationId: string, to: string): Promise<void>
    /** O que vai junto da próxima mensagem do dono a este agente, se ele for o CEO. */
    news(projectId: string, conversationId: string): Promise<ProjectNews>
    /** Pode ter mudado o que o CEO deste projeto tem de novo para saber. */
    onNews(listener: (projectId: string) => void): () => void
    /** Tira da conversa uma mensagem que não foi enviada ("Editar"). */
    removeUnsent(projectId: string, conversationId: string, messageId: string): Promise<void>
    /** Cria uma conversa vazia; o agente só é iniciado na primeira mensagem. */
    create(projectId: string, agent: AgentId): Promise<Conversation>
    rename(projectId: string, conversationId: string, name: string): Promise<void>
    /** Encerra o agente da conversa (se estiver rodando) e apaga o histórico dela. */
    remove(projectId: string, conversationId: string): Promise<void>
    /** Grava a nova ordem; `ids` traz as conversas do projeto na ordem desejada. */
    reorder(projectId: string, ids: string[]): Promise<void>
    /**
     * Liga ou desliga o bypass da conversa. Ao ligar, pedidos que já estavam
     * esperando resposta também são aprovados.
     */
    setBypass(projectId: string, conversationId: string, on: boolean): Promise<void>
    /**
     * Marca ou desmarca o CEO do projeto. Marcar tira a marca de quem a tinha. Só a tela
     * chama: nenhuma ferramenta de agente muda isto. Não existe nos chats rápidos.
     */
    setCeo(projectId: string, conversationId: string, on: boolean): Promise<void>
    /**
     * Troca o modelo e/ou o esforço da conversa. Com o agente rodando, vale a
     * partir da próxima mensagem. Devolve o que ficou valendo.
     */
    setSettings(
      projectId: string,
      conversationId: string,
      settings: Partial<AgentSettings>
    ): Promise<AgentSettings>
    /** Troca os ajustes fixos da conversa; vale a partir da próxima mensagem. */
    setPreset(
      projectId: string,
      conversationId: string,
      preset: Partial<ConversationPreset>
    ): Promise<ConversationPreset>
    /** Resumo em tempo real da conversa. */
    getSummary(projectId: string, conversationId: string): Promise<ConversationSummary>
    /**
     * Grava uma edição sua no resumo (a próxima atualização da IA mantém as suas mudanças).
     * Devolve o que ficou guardado: pode trazer novidades da IA que chegaram no meio.
     */
    setSummary(
      projectId: string,
      conversationId: string,
      edit: SummaryEdit
    ): Promise<ConversationSummary>
    /** Pede para a IA atualizar o resumo agora. */
    refreshSummary(projectId: string, conversationId: string): Promise<void>
    /** O resumo de alguma conversa mudou (ou começou/terminou de atualizar). */
    onSummary(
      listener: (change: {
        projectId: string
        conversationId: string
        summary: ConversationSummary
      }) => void
    ): () => void
    /** Encerra e apaga todas as conversas do projeto (usado ao remover o projeto). */
    removeAll(projectId: string): Promise<void>
  }
  drafts: {
    // O que você escreveu e ainda não enviou, por conversa. Some ao enviar, ao apagar o
    // texto, ao excluir a conversa e ao remover o projeto.
    get(projectId: string, conversationId: string): Promise<StoredDraft>
    /**
     * Guarda o rascunho (vazio = apaga). `now` grava já; senão, espera meio segundo sem
     * mudanças. Termina quando chega ao disco e falha se não deu para guardar.
     */
    save(projectId: string, conversationId: string, draft: ChatDraft, now: boolean): Promise<void>
    /** O que já estava preenchido num cartão de pergunta ainda sem resposta. */
    getQuestion(
      projectId: string,
      conversationId: string,
      requestId: string
    ): Promise<QuestionPartial | null>
    /** Guarda o preenchimento de um cartão de pergunta, até responder ou fechar. */
    saveQuestion(
      projectId: string,
      conversationId: string,
      requestId: string,
      partial: QuestionPartial
    ): Promise<void>
    /** Grava já o que estiver esperando (ao sair da conversa). */
    flush(projectId: string): Promise<void>
  }
  agents: {
    /**
     * Modelos e esforços de cada IA, como o Claude Code e o Codex informam (a tela
     * aplica com setCatalog antes de desenhar os menus).
     */
    catalog(): Promise<AgentCatalog[]>
    /** A lista de modelos mudou (lançamento novo, Claude Code atualizado). */
    onCatalog(listener: (list: AgentCatalog[]) => void): () => void
    /** Responde a um pedido de autorização (evento 'permission'). */
    /** `next`: permite também as próximas 4 do mesmo agente para o mesmo destino (S26). */
    respond(sessionId: string, requestId: string, allow: boolean, next?: boolean): Promise<void>
    /**
     * Responde a uma pergunta com opções (evento 'question'). `null` = fechar sem
     * responder (o agente segue sabendo que você não respondeu).
     */
    answer(sessionId: string, requestId: string, answers: QuestionAnswers | null): Promise<void>
    /** Interrompe a resposta em andamento; a conversa continua aberta. */
    interrupt(sessionId: string): Promise<void>
    /**
     * "Parar todos": interrompe todo agente do projeto que trabalha ou espera você, e cancela as
     * automações rodando, na fila ou esperando aprovação.
     */
    interruptAll(projectId: string): Promise<void>
    stop(sessionId: string): Promise<void>
  }
}
