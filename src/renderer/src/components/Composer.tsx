// Caixa de mensagem da conversa. Digitar "/" abre o menu de skills: a escolhida
// vira uma etiqueta acima do texto e vai junto com a próxima mensagem.
// Anexos: colar uma imagem (Ctrl+V), arrastar arquivos para a caixa ou usar o clipe.
// O que não foi enviado fica guardado por conversa (lib/drafts.ts).
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { MAX_WAITING } from '../../../shared/chat'
import type { Attachment, PickedSkill, Skill } from '../../../shared/types'
import {
  attachFiles,
  clearDraft,
  isEmptyDraft,
  leaveDraft,
  openDraft,
  pickFiles,
  updateDraft,
  useDraft
} from '../lib/drafts'
import { useGuess } from '../lib/timing'
import { AttachmentList } from './AttachmentList'
import { Button, IconButton } from './ui/Button'
import { Icon } from './ui/Icon'
import { ResizeHandle, useSize } from './ui/ResizeHandle'

/** Até onde o campo cresce com o texto, uma medida só para todas as conversas (projetos e chats rápidos). */
const HEIGHT_KEY = 'the-tree:composer-height'

interface Props {
  projectId: string
  conversationId: string
  agentName: string
  /** Modelo e esforço de agora: trocou, a estimativa é refeita. */
  choice: string
  /** Agente trabalhando ou iniciando: a mensagem fica em espera em vez de ir agora. */
  busy: boolean
  /** Mostra "Parar" no lugar de "Enviar". */
  canInterrupt: boolean
  /** Não cabe mais nenhuma mensagem em espera. */
  waitingFull: boolean
  /** Skills que esta conversa pode usar (globais e as deste projeto). */
  loadSkills(): Promise<Skill[]>
  onSend(text: string, skills: PickedSkill[], attachments: Attachment[]): void
  onInterrupt(): void
}

/** "/" no começo ou depois de um espaço, seguido do que já foi digitado do nome. */
const SLASH = /(^|\s)\/([^\s/]*)$/

interface SlashMenu {
  /** Posição da "/" no texto. */
  start: number
  query: string
}

function matches(skill: Skill, query: string): boolean {
  const q = query.toLowerCase()
  return skill.name.toLowerCase().includes(q) || skill.description.toLowerCase().includes(q)
}

export function Composer({
  projectId,
  conversationId,
  agentName,
  choice,
  busy,
  canInterrupt,
  waitingFull,
  loadSkills,
  onSend,
  onInterrupt
}: Props) {
  const state = useDraft(conversationId)
  const { text, skills: picked, attachments: files } = state.draft
  const setText = (value: string): void =>
    updateDraft(projectId, conversationId, (d) => ({ ...d, text: value }))
  const setPicked = (change: (list: PickedSkill[]) => PickedSkill[]): void =>
    updateDraft(projectId, conversationId, (d) => ({ ...d, skills: change(d.skills) }))
  const [menu, setMenu] = useState<SlashMenu | null>(null)
  const [options, setOptions] = useState<Skill[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [active, setActive] = useState(0)
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  const height = useSize(HEIGHT_KEY)
  // O campo tem a altura do texto, até a que o dono ajustou. Enquanto ele ajusta, e até esta
  // mensagem sair, fica na altura escolhida: encolher ao soltar pareceria que não funcionou.
  const [held, setHeld] = useState(false)
  const lastHeight = useRef(height)
  const caretRef = useRef<number | null>(null)
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    void openDraft(projectId, conversationId)
    return () => leaveDraft(projectId)
  }, [projectId, conversationId])

  useLayoutEffect(() => {
    if (height !== lastHeight.current) setHeld(height !== null)
    lastHeight.current = height
  }, [height])
  const empty = text === ''
  useEffect(() => {
    if (empty) setHeld(false)
  }, [empty, conversationId])

  const guess = useGuess(projectId, conversationId, text, busy, choice)
  const written = !isEmptyDraft(state.draft)
  const canSend = written && !(busy && waitingFull) && state.copying === 0

  const pickedIds = new Set(picked.map((s) => s.id))
  const filtered = menu
    ? (options ?? []).filter((s) => !pickedIds.has(s.id) && matches(s, menu.query))
    : []

  // Depois de escolher uma skill, o cursor volta para onde estava a "/".
  useEffect(() => {
    const field = fieldRef.current
    if (field && caretRef.current !== null) {
      field.focus()
      field.setSelectionRange(caretRef.current, caretRef.current)
      caretRef.current = null
    }
  }, [text])

  // Item ativo sempre visível ao navegar com as setas.
  useEffect(() => {
    document
      .querySelector('.skill-menu [aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [active])

  /** Abre, atualiza ou fecha o menu conforme o texto antes do cursor. */
  const updateMenu = (value: string, caret: number): void => {
    const match = SLASH.exec(value.slice(0, caret))
    if (!match) {
      setMenu(null)
      return
    }
    const query = match[2]
    if (!menu) {
      // Lista nova a cada abertura: pega skills adicionadas nesse meio tempo.
      setActive(0)
      setLoadError(null)
      loadSkills()
        .then(setOptions)
        .catch((err) => setLoadError(err instanceof Error ? err.message : String(err)))
    } else if (query !== menu.query) {
      setActive(0)
    }
    setMenu({ start: caret - query.length - 1, query })
  }

  const choose = (skill: Skill): void => {
    if (!menu) return
    const end = menu.start + 1 + menu.query.length
    caretRef.current = menu.start
    // Texto e skill mudam juntos, numa gravação só.
    updateDraft(projectId, conversationId, (d) => ({
      ...d,
      text: d.text.slice(0, menu.start) + d.text.slice(end),
      skills: [...d.skills, { id: skill.id, name: skill.name, description: skill.description }]
    }))
    setMenu(null)
  }

  const submit = (): void => {
    if (!canSend) return
    onSend(text.trim(), picked, files)
    clearDraft(projectId, conversationId)
    setMenu(null)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (menu) {
      if (event.key === 'Escape') {
        event.preventDefault()
        setMenu(null)
        return
      }
      if (filtered.length > 0) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const step = event.key === 'ArrowDown' ? 1 : -1
          setActive((i) => (i + step + filtered.length) % filtered.length)
          return
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          event.preventDefault()
          choose(filtered[Math.min(active, filtered.length - 1)])
          return
        }
      }
    }
    // Backspace com o campo vazio tira a última skill escolhida.
    if (event.key === 'Backspace' && text === '' && picked.length > 0) {
      setPicked((list) => list.slice(0, -1))
      return
    }
    // Enter envia, ou deixa em espera com o agente trabalhando; Shift+Enter quebra a linha.
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      submit()
    }
  }

  const alerts = [
    ...state.notices,
    ...(state.fileError ? [state.fileError] : []),
    ...(state.unsaved
      ? ['Não deu para guardar este texto. Copie antes de sair desta conversa.']
      : [])
  ]

  return (
    <div
      className={`chat__composer ${dragging ? 'chat__composer--drop' : ''}`}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false)
      }}
      onDrop={(event) => {
        if (event.dataTransfer.files.length === 0) return
        event.preventDefault()
        setDragging(false)
        void attachFiles(projectId, conversationId, [...event.dataTransfer.files])
      }}
    >
      <ResizeHandle
        storageKey={HEIGHT_KEY}
        label="Altura do campo de mensagem"
        target={fieldRef}
        edge="top"
      />
      {menu && (
        <div className="skill-menu" role="listbox" aria-label="Skills">
          <p className="popover__title">Skills</p>
          {loadError && <p className="popover__hint">{loadError}</p>}
          {!loadError && options === null && <p className="popover__hint">Carregando…</p>}
          {options !== null && options.length === 0 && (
            <p className="popover__hint">
              Nenhuma skill ainda. Adicione na aba Skills do projeto ou no menu Skills.
            </p>
          )}
          {options !== null && options.length > 0 && filtered.length === 0 && (
            <p className="popover__hint">Nenhuma skill com &quot;{menu.query}&quot;.</p>
          )}
          {filtered.map((skill, index) => (
            <button
              key={skill.id}
              type="button"
              role="option"
              aria-selected={index === active}
              className="popover__item skill-menu__item"
              // mousedown: escolhe antes de o campo perder o foco.
              onMouseDown={(event) => {
                event.preventDefault()
                choose(skill)
              }}
              onMouseEnter={() => setActive(index)}
            >
              <Icon name="skill" />
              <span className="card__body">
                <span className="popover__item-name truncate">{skill.name}</span>
                {skill.description && (
                  <span className="text-caption truncate">{skill.description}</span>
                )}
              </span>
              <span className="badge">{skill.projectId === null ? 'Global' : 'Projeto'}</span>
            </button>
          ))}
        </div>
      )}

      {picked.length > 0 && (
        <div className="chip-row" aria-label="Skills desta mensagem">
          {picked.map((skill) => (
            <span key={skill.id} className="chip" title={skill.description || skill.name}>
              <Icon name="skill" />
              {skill.name}
              <button
                type="button"
                className="chip__remove"
                aria-label={`Tirar a skill ${skill.name}`}
                onClick={() => setPicked((list) => list.filter((s) => s.id !== skill.id))}
              >
                <Icon name="dismiss" />
              </button>
            </span>
          ))}
        </div>
      )}

      {(files.length > 0 || state.copying > 0) && (
        <div className="composer__files">
          <AttachmentList
            attachments={files}
            onRemove={(file) =>
              updateDraft(projectId, conversationId, (d) => ({
                ...d,
                attachments: d.attachments.filter((f) => f.path !== file.path)
              }))
            }
          />
          {state.copying > 0 && <span className="text-caption">Anexando…</span>}
        </div>
      )}
      {alerts.map((alert) => (
        <p key={alert} className="notice composer__error" role="alert">
          {alert}
        </p>
      ))}

      <textarea
        ref={fieldRef}
        className="field chat__field"
        style={height === null ? undefined : held ? { height } : { maxHeight: `min(${height}px, 50vh)` }}
        value={text}
        // Por um instante ao abrir, até o rascunho guardado chegar.
        readOnly={!state.loaded}
        placeholder={`Mensagem para o ${agentName} (digite / para usar uma skill; cole ou arraste arquivos)`}
        aria-label={`Mensagem para o ${agentName}`}
        aria-expanded={menu !== null}
        aria-autocomplete="list"
        onChange={(event) => {
          setText(event.target.value)
          updateMenu(event.target.value, event.target.selectionStart)
        }}
        onKeyDown={onKeyDown}
        onPaste={(event) => {
          // Print ou arquivo copiado: vira anexo. Texto colado segue normal.
          const pasted = [...event.clipboardData.files]
          if (pasted.length === 0) return
          event.preventDefault()
          void attachFiles(projectId, conversationId, pasted)
        }}
        onClick={(event) => updateMenu(text, event.currentTarget.selectionStart)}
        onBlur={() => setMenu(null)}
      />
      <div className="composer__actions">
        <IconButton
          icon="attach"
          label="Anexar arquivos"
          onClick={() => void pickFiles(projectId, conversationId)}
        />
        <span className="step-panel__spacer" />
        {guess && (
          <span className="text-caption composer__guess" title="Pelo tempo das suas respostas parecidas. É só uma ideia.">
            {guess}
          </span>
        )}
        {canInterrupt && (
          <Button icon="stop" onClick={onInterrupt}>
            Parar
          </Button>
        )}
        {busy && written ? (
          <Button
            variant="accent"
            disabled={!canSend}
            title={
              waitingFull
                ? `Já há ${MAX_WAITING} mensagens em espera. Cancele uma para escrever outra.`
                : `Vai quando o ${agentName} terminar.`
            }
            onClick={submit}
          >
            Deixar em espera
          </Button>
        ) : canInterrupt ? null : (
          <Button variant="accent" icon="send" disabled={!canSend} onClick={submit}>
            Enviar
          </Button>
        )}
      </div>
    </div>
  )
}
