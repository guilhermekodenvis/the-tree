// Conversa com um agente: histórico, pedidos de autorização e caixa de mensagem.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { agentInfo, menuModels, type Choice } from '../../../shared/agents'
import { MAX_WAITING, RESUMES } from '../../../shared/chat'
import { authorLabel } from '../../../shared/board'
import { powerKey } from '../../../shared/integrity'
import { whenText } from '../../../shared/usage'
import type {
  AgentId,
  AgentSettings,
  Attachment,
  ChatItem,
  ConversationPreset,
  LongText,
  MessageAuthor,
  NoteChange,
  PickedSkill,
  QuestionAnswers,
  SessionStatus,
  Skill
} from '../../../shared/types'
import type { Chat } from '../hooks/useConversations'
import { isEmptyDraft, useDraft, type ConversationRef } from '../lib/drafts'
import { jumpTo, useJump } from '../lib/jump'
import { useTiming } from '../lib/timing'
import { AttachmentList } from './AttachmentList'
import { Composer } from './Composer'
import { ConversationPanel, type CeoChoice } from './ConversationPanel'
import { Markdown } from './Markdown'
import { MarkdownReader } from './MarkdownReader'
import { NewsTag } from './NewsList'
import { OffNote } from './OffNote'
import { QuestionCard } from './QuestionCard'
import { PassList } from './PassList'
import { ResumeLine } from './ResumeLine'
import { WaitingList } from './WaitingList'
import { Button, IconButton } from './ui/Button'
import { Icon } from './ui/Icon'

interface Props {
  /** Projeto da conversa (caminhos relativos nos links partem dele). */
  projectId: string
  conversationId: string
  /** Ajustes fixos (painel ao lado, aba Configurações). */
  preset: ConversationPreset
  onPresetChange(change: Partial<ConversationPreset>): void
  /** Marca de CEO do projeto; ausente nos chats rápidos, que não têm CEO. */
  ceo?: CeoChoice
  chat: Chat
  title: string
  /**
   * A conversa está na frente. Escondida (aba de outro projeto), a lista não
   * tem altura e não dá para rolar; ao voltar, ela vai para o fim.
   */
  visible: boolean
  agent: AgentId
  agentName: string
  starting: boolean
  startError: string | null
  /** Modelo e esforço da conversa. */
  settings: AgentSettings
  onSettingsChange(change: Partial<AgentSettings>): void
  /** Bypass ligado: os pedidos de autorização são aprovados sozinhos. */
  bypass: boolean
  onBypassChange(on: boolean): void
  /** Skills que a conversa pode usar no menu "/". */
  loadSkills(): Promise<Skill[]>
  onSend(text: string, skills: PickedSkill[], attachments: Attachment[]): void
  /** Botões de uma mensagem "Não enviada". */
  onRetry(messageId: string): void
  onEditUnsent(messageId: string): void
  /** Botões de uma mensagem "Em espera". */
  onSendWaiting(messageId: string): void
  onCancelWaiting(messageId: string): void
  onEditWaiting(messageId: string): void
  onRespond(requestId: string, allow: boolean, next?: boolean): void
  /** Cancela o "Permitir as próximas 5" para um destino; ausente nos chats rápidos. */
  onCancelPass?(to: string): void
  onAnswer(requestId: string, answers: QuestionAnswers | null): void
  onInterrupt(): void
}

const STATUS_LABEL: Record<SessionStatus, string> = {
  idle: 'Pronto',
  running: 'Trabalhando…',
  waiting: 'Aguardando você',
  error: 'O agente parou. Envie uma mensagem para reiniciar.'
}

/** Painel ao lado da conversa aberto ou fechado, lembrado neste computador. */
const PANEL_KEY = 'the-tree:chat-panel'

function readPanelOpen(): boolean {
  try {
    return localStorage.getItem(PANEL_KEY) !== '0'
  } catch {
    return true
  }
}

/** Distância do fim (em px) abaixo da qual a conversa segue rolando sozinha. */
const STICKY_SCROLL = 80

/** Quanto tempo a mensagem achada fica realçada. */
const FOUND_MS = 2000

function statusText(chat: Chat, starting: boolean): string {
  if (starting) return 'Iniciando…'
  if (chat.sessionId === null && chat.status === 'idle') {
    return chat.items.length === 0
      ? 'Envie uma mensagem para começar.'
      : 'Conversa salva. Envie uma mensagem para continuar.'
  }
  return STATUS_LABEL[chat.status]
}

/** De quem veio: outro agente, ou um card do quadro com quem escreveu cada texto. */
function fromText({ name, card }: MessageAuthor): string {
  if (!card) return `De ${name}`
  const labels = [...new Set(card.parts.map(authorLabel))]
  const each =
    labels.length === 1
      ? labels
      : card.parts.map((p) => `${p.field === 'title' ? 'Título' : 'Descrição'}: ${authorLabel(p)}`)
  return `Card movido por ${card.moved ?? 'você'} · ${each.join(' · ')}`
}

export function ChatView(props: Props) {
  const {
    projectId,
    conversationId,
    preset,
    onPresetChange,
    ceo,
    chat,
    title,
    visible,
    agent,
    agentName,
    starting,
    startError,
    settings,
    onSettingsChange,
    bypass,
    onBypassChange,
    loadSkills,
    onSend,
    onRetry,
    onEditUnsent,
    onSendWaiting,
    onCancelWaiting,
    onEditWaiting,
    onRespond,
    onCancelPass,
    onAnswer,
    onInterrupt
  } = props
  const listRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)

  // Segue o fim da conversa conforme chegam mensagens, a não ser que você
  // tenha rolado para cima para reler algo. Também ao voltar para a aba do projeto.
  useEffect(() => {
    const list = listRef.current
    if (list && stickToBottom.current) list.scrollTop = list.scrollHeight
  }, [chat.items, visible])

  // A conversa pode carregar numa aba de projeto escondida (sem altura) ou a
  // janela pode mudar de tamanho: quando a lista ganha tamanho, volta para o fim.
  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const observer = new ResizeObserver(() => {
      if (stickToBottom.current) list.scrollTop = list.scrollHeight
    })
    observer.observe(list)
    return () => observer.disconnect()
  }, [])

  // Clique num aviso do Windows desta conversa: mostra o fim, mesmo que você tivesse
  // rolado para cima antes de sair.
  useEffect(
    () =>
      window.api.activity.onOpen((target) => {
        if (target.conversationId !== conversationId) return
        stickToBottom.current = true
        const list = listRef.current
        if (list) list.scrollTop = list.scrollHeight
      }),
    [conversationId]
  )

  // Veio da pesquisa ou de "Esperando você": vai à mensagem pedida, que fica realçada um
  // instante. A conversa pode ainda estar carregando; tenta de novo quando os itens chegam.
  const jump = useJump(conversationId)
  const [found, setFound] = useState<string | null>(null)
  useEffect(() => {
    const list = listRef.current
    if (!jump || !visible || !list) return
    if (jump.item === null) {
      stickToBottom.current = true
      list.scrollTop = list.scrollHeight
      jumpTo(null)
      return
    }
    // O embrulho da mensagem não ocupa lugar: quem tem posição é o que está dentro.
    const target = list.querySelector(`[data-item="${CSS.escape(jump.item)}"]`)?.firstElementChild
    if (!target) return
    stickToBottom.current = false
    target.scrollIntoView({ block: target.clientHeight > list.clientHeight ? 'start' : 'center' })
    setFound(jump.item)
    jumpTo(null)
  }, [jump, visible, chat.items])
  useEffect(() => {
    if (!found) return
    const timer = window.setTimeout(() => setFound(null), FOUND_MS)
    return () => window.clearTimeout(timer)
  }, [found])

  const info = agentInfo(agent)
  const busy = starting || chat.status === 'running' || chat.status === 'waiting'
  const status = statusText(chat, starting)
  // O tempo da resposta fica na linha do painel; sem ela à vista, vem para o cabeçalho.
  const timing = useTiming(conversationId)
  const [summaryShown, setSummaryShown] = useState(false)
  const time =
    !summaryShown && !starting && chat.status === 'running' ? (timing?.short ?? null) : null

  // Leitor de .md/.mdx à direita. Pilha: seguir um link dentro do arquivo empilha,
  // "voltar" desempilha; abrir pela conversa começa de novo.
  const [reader, setReader] = useState<{ path: string; base?: string }[]>([])
  const openFile = useCallback((path: string) => setReader([{ path }]), [])
  const current = reader[reader.length - 1]
  const [panelOpen, setPanelOpen] = useState(readPanelOpen)
  const togglePanel = (open: boolean): void => {
    setPanelOpen(open)
    try {
      localStorage.setItem(PANEL_KEY, open ? '1' : '0')
    } catch {
      // Sem armazenamento local: só não é lembrado.
    }
  }

  return (
    <div className="chat-layout">
      <div className="chat">
        <header className="chat__header">
          <span className={`dot dot--${agent}`} />
          <div className="card__body">
            <div className="chat__title truncate">{title}</div>
            <div className="text-caption truncate" title={time ? `${status} · ${time}` : status}>
              {/* O minuto que vira não é estado novo: fica fora do que o leitor de tela anuncia. */}
              <span role="status">
                {agentName} · {status}
              </span>
              {time && ` · ${time}`}
            </div>
          </div>
          <ChoiceSelect
            label="Modelo"
            choices={menuModels(agent, settings.model)}
            value={settings.model}
            onChange={(model) => onSettingsChange({ model })}
          />
          <ChoiceSelect
            label="Esforço"
            choices={info?.efforts ?? []}
            value={settings.effort}
            onChange={(effort) => onSettingsChange({ effort })}
          />
          <button
            type="button"
            role="switch"
            aria-checked={bypass}
            className="switch"
            title={
              bypass
                ? `Bypass ligado: o ${agentName} altera arquivos e roda comandos sem perguntar.`
                : `Ligue para o ${agentName} agir sem pedir autorização a cada passo.`
            }
            onClick={() => onBypassChange(!bypass)}
          >
            Bypass
            <span className="switch__track">
              <span className="switch__thumb" />
            </span>
          </button>
          {!panelOpen && (
            <IconButton
              icon="panel"
              label="Mostrar o painel (resumo e configurações da conversa)"
              onClick={() => togglePanel(true)}
            />
          )}
        </header>
        <OffNote keys={[powerKey.bypass(projectId, conversationId)]} />

        <div
          className="chat__messages"
          ref={listRef}
          onScroll={(event) => {
            const list = event.currentTarget
            stickToBottom.current =
              list.scrollHeight - list.scrollTop - list.clientHeight < STICKY_SCROLL
          }}
        >
          {chat.items.length === 0 && (
            <p className="text-caption">
              {bypass
                ? `Peça algo sobre este projeto. Com o bypass ligado, o ${agentName} altera arquivos e roda comandos sem perguntar.`
                : `Peça algo sobre este projeto. O ${agentName} lê os arquivos livremente e pede a sua autorização antes de alterar algo ou rodar comandos.`}
            </p>
          )}
          {chat.items.map((item) => (
            <div
              key={`${item.kind}-${item.id}`}
              data-item={`${item.kind}-${item.id}`}
              className={`chat__item ${found === `${item.kind}-${item.id}` ? 'chat__item--found' : ''}`}
            >
              <ChatItemView
                item={item}
                conversation={{ projectId, conversationId }}
                unsentActions={
                  item.kind === 'user' && item.unsent?.state === 'failed' ? (
                    <UnsentActions
                      conversationId={conversationId}
                      busy={busy}
                      onRetry={() => {
                        stickToBottom.current = true
                        onRetry(item.id)
                      }}
                      onEdit={() => onEditUnsent(item.id)}
                    />
                  ) : undefined
                }
                onRespond={onRespond}
                onAnswer={onAnswer}
                onOpenFile={openFile}
              />
            </div>
          ))}
          {startError && (
            <p className="notice" role="alert">
              {startError}
            </p>
          )}
        </div>

        <ResumeLine
          resume={chat.resume}
          ai={agentName}
          onTurnOn={() => void window.api.conversations.setContinueOnLimit(projectId, conversationId, true)}
          onAnswer={(go) => void window.api.conversations.answerResume(projectId, conversationId, go)}
        />
        {onCancelPass && <PassList agent={title} passes={chat.passes} onCancel={onCancelPass} />}
        <WaitingList
          conversationId={conversationId}
          messages={chat.waiting}
          paused={chat.paused}
          onSendNow={(id) => {
            stickToBottom.current = true
            onSendWaiting(id)
          }}
          onCancel={onCancelWaiting}
          onEdit={onEditWaiting}
        />
        <Composer
          projectId={projectId}
          conversationId={conversationId}
          agentName={agentName}
          choice={`${settings.model} ${settings.effort}`}
          busy={busy}
          canInterrupt={busy && !starting}
          waitingFull={chat.waiting.length >= MAX_WAITING}
          loadSkills={loadSkills}
          onSend={(text, skills, attachments) => {
            stickToBottom.current = true
            onSend(text, skills, attachments)
          }}
          onInterrupt={onInterrupt}
        />
      </div>
      {/* O leitor de .md ocupa o lugar do painel enquanto estiver aberto. */}
      {panelOpen && !current && (
        <ConversationPanel
          projectId={projectId}
          conversationId={conversationId}
          preset={preset}
          onPresetChange={onPresetChange}
          continueOnLimit={chat.continueOnLimit}
          onContinueOnLimit={(on) =>
            void window.api.conversations.setContinueOnLimit(projectId, conversationId, on)
          }
          ceo={ceo}
          title={title}
          loadSkills={loadSkills}
          onSummaryShown={setSummaryShown}
          onClose={() => togglePanel(false)}
        />
      )}
      {current && (
        <MarkdownReader
          key={`${current.base ?? ''}|${current.path}`}
          projectId={projectId}
          path={current.path}
          base={current.base}
          canGoBack={reader.length > 1}
          onBack={() => setReader((stack) => stack.slice(0, -1))}
          onNavigate={(path, base) => setReader((stack) => [...stack, { path, base }])}
          onClose={() => setReader([])}
        />
      )}
    </div>
  )
}

/**
 * Seletor de modelo ou de esforço. Some quando o agente não oferece a escolha.
 * Pode ser trocado a qualquer momento; vale a partir da próxima mensagem.
 */
function ChoiceSelect({
  label,
  choices,
  value,
  onChange
}: {
  label: string
  choices: Choice[]
  value: string | null
  onChange(value: string): void
}) {
  if (choices.length === 0 || value === null) return null
  return (
    <label className="select" title={`${label}: vale a partir da próxima mensagem`}>
      <span className="select__label">{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {choices.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.label}
          </option>
        ))}
      </select>
    </label>
  )
}

/** Embaixo de uma mensagem que não chegou ao agente. */
function UnsentActions({
  conversationId,
  busy,
  onRetry,
  onEdit
}: {
  conversationId: string
  busy: boolean
  onRetry(): void
  onEdit(): void
}) {
  // "Editar" devolve tudo à caixa: só com ela vazia, para não passar por cima de outro texto.
  const { draft, copying } = useDraft(conversationId)
  const occupied = !isEmptyDraft(draft) || copying > 0
  return (
    <div className="unsent__actions">
      <span className="unsent__label">Não enviada</span>
      <Button disabled={busy} onClick={onRetry}>
        Tentar de novo
      </Button>
      <Button
        disabled={occupied}
        title={occupied ? 'Envie ou apague o texto da caixa primeiro.' : undefined}
        onClick={onEdit}
      >
        Editar
      </Button>
    </div>
  )
}

/** Um item da conversa (também usado no histórico das automações). */
const showWhole = (el: HTMLElement | null): void => el?.scrollIntoView({ block: 'nearest' })

/** Cada mudança com o antes e o depois. */
export function ChangeList({ changes }: { changes: NoteChange[] }) {
  return changes.map((change, index) => (
    <div key={index} className="chat__change">
      <span className="settings-row__name">{change.label}</span>
      {change.before !== undefined && (
        <>
          <span className="text-caption">Antes</span>
          <pre className="permission__detail">{change.before || 'Nenhuma'}</pre>
          <span className="text-caption">Depois</span>
        </>
      )}
      <pre className="permission__detail">{change.after || 'Nenhuma'}</pre>
    </div>
  ))
}

/** Nota de uma mudança feita por um agente, com o antes e o depois ali mesmo. */
function ChangeNote({ text, changes }: { text: string; changes: NoteChange[] }) {
  const [open, setOpen] = useState(false)
  // Sem "antes" não é uma mudança: é o código ou os e-mails de uma automação.
  const show = changes.some((c) => c.before !== undefined)
    ? 'Ver o que mudou'
    : changes.every((c) => c.label.startsWith('E-mail'))
      ? 'Ver os e-mails'
      : changes.every((c) => c.label === 'Texto da skill')
        ? 'Ver o texto'
        : 'Ver o código'
  return (
    <>
      <p className="chat__note">
        {text}{' '}
        <button
          type="button"
          className="link"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? 'Esconder' : show}
        </button>
      </p>
      {open && (
        // No fim da conversa, abriria escondido embaixo da caixa de mensagem.
        <div className="chat__changes" ref={showWhole}>
          <ChangeList changes={changes} />
        </div>
      )}
    </>
  )
}

/** Texto longo de um cartão: começa recolhido, com o tamanho dele à vista. */
function LongDetail({ label, text }: LongText) {
  const [open, setOpen] = useState(false)
  const lines = text.split('\n').length
  return (
    <div className="permission__long">
      <p className="text-caption">
        {label} ({lines === 1 ? '1 linha' : `${lines} linhas`}).{' '}
        <button
          type="button"
          className="link"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          {open ? 'Esconder' : 'Ver tudo'}
        </button>
      </p>
      {open && <pre className="permission__detail permission__detail--long">{text}</pre>}
    </div>
  )
}

export function ChatItemView({
  item,
  conversation,
  unsentActions,
  onRespond,
  onAnswer,
  onOpenFile
}: {
  item: ChatItem
  /** Dona do item, para guardar respostas pela metade; ausente nas automações. */
  conversation?: ConversationRef
  /** O que aparece embaixo de uma mensagem não enviada. */
  unsentActions?: ReactNode
  onRespond(requestId: string, allow: boolean, next?: boolean): void
  /** Responde a uma pergunta com opções; sem isso, o cartão só mostra. */
  onAnswer?(requestId: string, answers: QuestionAnswers | null): void
  /** Abre um .md/.mdx citado na resposta no leitor ao lado. */
  onOpenFile?(path: string): void
}) {
  switch (item.kind) {
    case 'user': {
      if (item.byApp) {
        return (
          <p className="chat__note">
            O The Tree pediu para continuar{item.at ? ` ${whenText(item.at, Date.now())}` : ''} (
            {item.byApp.n} de {RESUMES}).
          </p>
        )
      }
      const bubble = (
        <div className={`bubble ${item.from ? 'bubble--agent' : 'bubble--user'}`}>
          {item.from && <div className="bubble__from">{fromText(item.from)}</div>}
          {item.news && item.news.length > 0 && <NewsTag entries={item.news} />}
          {item.skills && item.skills.length > 0 && (
            <div className="chip-row">
              {item.skills.map((name) => (
                <span key={name} className="chip chip--static">
                  <Icon name="skill" />
                  {name}
                </span>
              ))}
            </div>
          )}
          {item.attachments && item.attachments.length > 0 && (
            <AttachmentList attachments={item.attachments} />
          )}
          {item.text}
        </div>
      )
      if (!unsentActions) return bubble
      return (
        <div className="unsent">
          {bubble}
          {unsentActions}
        </div>
      )
    }
    case 'assistant':
      return <Markdown text={item.text} onOpenFile={onOpenFile} />
    case 'tool':
      return (
        <div className="tool-line" title={item.detail}>
          <span className="tool-line__name">{item.name}</span>
          <span className="text-mono truncate">{item.detail}</span>
        </div>
      )
    case 'note':
      return item.changes?.length ? (
        <ChangeNote text={item.text} changes={item.changes} />
      ) : (
        <p className="chat__note">{item.text}</p>
      )
    case 'error':
      return (
        <p className="notice" role="alert">
          {item.text}
        </p>
      )
    case 'question':
      return (
        <QuestionCard
          item={item}
          conversation={conversation}
          onAnswer={onAnswer ? (answers) => onAnswer(item.id, answers) : undefined}
        />
      )
    case 'permission':
      if (item.state === 'auto') {
        return (
          <div className="tool-line tool-line--auto" title={item.detail}>
            <span className="tool-line__name">Bypass</span>
            <span className="truncate">
              {item.title} · <span className="text-mono">{item.detail.split('\n')[0]}</span>
            </span>
          </div>
        )
      }
      return (
        <div className="permission">
          <div className="permission__title">{item.title}</div>
          <pre className="permission__detail">{item.detail}</pre>
          {item.more?.map((long, index) => <LongDetail key={index} {...long} />)}
          {item.state === 'pending' ? (
            <div className="permission__actions">
              <Button variant="accent" onClick={() => onRespond(item.id, true)}>
                Permitir
              </Button>
              {item.offersNext && (
                <Button
                  title="Esta e as 4 seguintes, do mesmo agente para o mesmo destino. Você continua vendo todas."
                  onClick={() => onRespond(item.id, true, true)}
                >
                  Permitir as próximas 5
                </Button>
              )}
              <Button onClick={() => onRespond(item.id, false)}>Negar</Button>
            </div>
          ) : (
            <div className="text-caption">
              {item.state === 'allowed' && 'Você permitiu.'}
              {item.state === 'allowed-next' && 'Você permitiu esta e as próximas 4.'}
              {item.state === 'denied' && 'Você negou.'}
              {item.state === 'cancelled' && 'Pedido cancelado.'}
            </div>
          )}
        </div>
      )
  }
}

