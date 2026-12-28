// Aba "Resumo em tempo real": o resumo é um texto Markdown, desenhado aqui como um painel
// de blocos. Um clique num trecho edita só aquele pedaço do texto. A mesma tela abre maior,
// numa janela por cima; enquanto isso, a do lado só mostra.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { fastInsert } from '../../lib/fastInsert'
import { FloatingMenu } from '../ui/FloatingMenu'
import { Button, IconButton } from '../ui/Button'
import { Icon } from '../ui/Icon'
import { BlockGuard, BlockView, renameTarget } from './Blocks'
import { removeLines } from './edits'
import { Inline } from './Inline'
import { Actions, Editable, PanelContext, usePanel } from './parts'
import { countItems, cut, parsePanel, type Panel, type Section } from './parse'
import { isDecisions, SummaryStore } from './store'
import { TimingLine } from './TimingLine'

interface Props {
  projectId: string
  conversationId: string
  /** Nome da conversa, para o título da janela maior. */
  title: string
  auto: boolean
  /** É o resumo do CEO, visto de outra conversa (a vista "Projeto"). */
  ofCeo?: boolean
}

export function SummaryTab({ projectId, conversationId, title, auto, ofCeo = false }: Props) {
  const [store] = useState(() => new SummaryStore(projectId, conversationId))
  useSyncExternalStore(store.subscribe, store.snapshot)
  useEffect(() => store.start(), [store])
  const [large, setLarge] = useState(false)

  if (!store.loaded) {
    return store.error ? (
      <p className="notice" role="alert">
        {store.error}
      </p>
    ) : (
      <p className="text-caption">Carregando…</p>
    )
  }
  const ceoName = ofCeo ? title : undefined
  return (
    <>
      <SummaryPanel
        store={store}
        conversationId={conversationId}
        ceoName={ceoName}
        auto={auto}
        readOnly={large}
        onEnlarge={() => setLarge(true)}
      />
      {large && (
        <LargePanel
          store={store}
          conversationId={conversationId}
          title={title}
          ceoName={ceoName}
          auto={auto}
          onClose={() => setLarge(false)}
        />
      )}
    </>
  )
}

/** "Abrir maior": o mesmo painel numa janela por cima. */
function LargePanel({
  store,
  conversationId,
  title,
  ceoName,
  auto,
  onClose
}: {
  store: SummaryStore
  conversationId: string
  title: string
  ceoName?: string
  auto: boolean
  onClose(): void
}) {
  const dialog = useRef<HTMLDivElement>(null)
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    dialog.current?.focus()
    const onKey = (event: KeyboardEvent): void => {
      // Com o menu aberto, o Esc é dele.
      if (event.key !== 'Escape' || document.querySelector('.popover--floating')) return
      if (store.editing) store.cancel()
      else close.current()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      before?.focus()
    }
  }, [store])

  return createPortal(
    <div
      className="modal-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        className="modal sum-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Resumo de ${title}`}
        tabIndex={-1}
        ref={dialog}
      >
        <header className="modal__header">
          <h2 className="modal__title truncate">Resumo de {title}</h2>
          <IconButton icon="dismiss" label="Fechar" onClick={onClose} />
        </header>
        <div className="modal__body">
          <SummaryPanel
            store={store}
            conversationId={conversationId}
            ceoName={ceoName}
            auto={auto}
            readOnly={false}
          />
        </div>
      </div>
    </div>,
    document.body
  )
}

function timeOf(ms: number): string {
  const d = new Date(ms)
  const today = new Date().toDateString() === d.toDateString()
  const time = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  return today ? `às ${time}` : `em ${d.toLocaleDateString('pt-BR')} às ${time}`
}

function SummaryPanel({
  store,
  conversationId,
  ceoName,
  auto,
  readOnly,
  onEnlarge
}: {
  store: SummaryStore
  conversationId: string
  /** Nome do CEO, quando o resumo dele é visto de outra conversa. */
  ceoName?: string
  auto: boolean
  readOnly: boolean
  /** Ausente dentro da própria janela maior. */
  onEnlarge?(): void
}) {
  const { text, updating, undo, whole } = store
  const root = useRef<HTMLDivElement>(null)
  const panel = useMemo(() => parsePanel(text), [text])
  const names = panel.sections.map((s) => (s.heading ? cut(text, s.heading.text) : ''))
  const decisions = names.findIndex(isDecisions)
  const error = store.actionError ?? store.error

  const goToDecisions = (): void => {
    store.setOpen([names[decisions]], true)
    root.current
      ?.querySelector(`[data-section="${decisions}"]`)
      ?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  const status = updating
    ? 'Atualizando o resumo…'
    : store.updatedAt
      ? `Atualizado ${timeOf(store.updatedAt)}`
      : 'Ainda sem resumo'

  return (
    <PanelContext.Provider value={{ store, text, readOnly }}>
      <div className="conv-summary" ref={root}>
        <div className="conv-summary__top">
          <div className="conv-summary__bar">
            <span className={`text-caption ${updating ? 'conv-summary__busy' : ''}`} role="status">
              {status}
            </span>
            {whole && !readOnly ? (
              <Button onClick={() => store.closeWhole()}>Voltar ao painel</Button>
            ) : (
              decisions !== -1 && <Button onClick={goToDecisions}>Decisões</Button>
            )}
            <IconButton
              icon="refresh"
              label="Atualizar agora"
              // Continua recebendo o clique: ele também confirma a caixa aberta.
              aria-disabled={updating}
              onClick={() => {
                if (!updating) void store.refresh()
              }}
            />
            {onEnlarge && (
              <IconButton
                icon="zoomIn"
                label="Abrir maior"
                disabled={readOnly}
                onClick={onEnlarge}
              />
            )}
            <MoreMenu names={names.filter(Boolean)} />
          </div>
          {/* O relógio é de quem está respondendo: fora da conversa dele, confundiria. */}
          {ceoName === undefined ? (
            <TimingLine conversationId={conversationId} />
          ) : (
            text.trim() && (
              <p className="text-caption">
                Este é o resumo do CEO, {ceoName}. Atualiza quando ele responde.
              </p>
            )
          )}
          {store.waiting && (
            <p className="text-caption" role="status">
              Há uma versão nova. Ela entra quando você terminar.
            </p>
          )}
          {undo && !store.editing && !whole && !readOnly && (
            <p className="text-caption" role="status">
              {undo.label}{' '}
              <button type="button" className="link" onClick={() => store.undoLast()}>
                Desfazer
              </button>
            </p>
          )}
          {error && (
            <p className="notice" role="alert">
              {error}
            </p>
          )}
        </div>

        {whole && !readOnly ? (
          <textarea
            ref={fastInsert}
            className="field conv-summary__editor text-mono"
            aria-label="Texto inteiro do resumo"
            placeholder="Escreva aqui o que quiser manter no resumo (aceita Markdown)."
            defaultValue={whole.value}
            onChange={(event) => {
              whole.value = event.target.value
            }}
            onBlur={() => store.saveWhole()}
          />
        ) : text.trim() ? (
          <PanelBody panel={panel} names={names} />
        ) : (
          <p className="step-panel__note">
            {ceoName === undefined
              ? 'O painel aparece aqui depois da primeira resposta do agente.'
              : 'O CEO ainda não tem resumo. Ele aparece depois da primeira resposta.'}
          </p>
        )}

        <p className="step-panel__note">
          {auto
            ? 'Atualiza sozinho depois de cada resposta. Clique em qualquer item para editar: as suas mudanças são mantidas.'
            : ceoName === undefined
              ? 'A atualização automática está desligada (aba Configurações). Use "Atualizar agora".'
              : 'A atualização automática está desligada na conversa do CEO: a chave fica lá, em Configurações. Use "Atualizar agora".'}
        </p>
      </div>
    </PanelContext.Provider>
  )
}

function MoreMenu({ names }: { names: string[] }) {
  const { store, text, readOnly } = usePanel()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const item = (label: string, action: () => void): React.ReactNode => (
    <button
      type="button"
      role="menuitem"
      className="popover__item"
      onClick={() => {
        setOpen(false)
        action()
      }}
    >
      {label}
    </button>
  )
  return (
    <div ref={anchor}>
      <IconButton
        icon="more"
        label="Mais opções"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={readOnly}
        onClick={() => setOpen(!open)}
      />
      {open && (
        <FloatingMenu anchor={anchor} align="end" onClose={() => setOpen(false)}>
          {!store.whole && item('Editar o texto inteiro', () => store.openWhole())}
          {item('Copiar o resumo', () => {
            // Igual ao que está guardado: é o que os outros agentes leem.
            navigator.clipboard
              .writeText(text)
              .catch(() => store.fail('Não deu para copiar. Selecione o texto e use Ctrl+C.'))
          })}
          {item('Abrir todas as seções', () => store.setOpen(names, true))}
          {item('Fechar todas as seções', () => store.setOpen(names, false))}
        </FloatingMenu>
      )}
    </div>
  )
}

function PanelBody({ panel, names }: { panel: Panel; names: string[] }) {
  const { store, text } = usePanel()
  const { title, sections } = panel
  const target = title && renameTarget(text, title)
  return (
    <div className="sum">
      {title && target && (
        <div className="sum-hover">
          {store.editing?.target.id === target.id ? (
            <Editable target={target}>{null}</Editable>
          ) : (
            <h2 className="sum-title">
              <Inline text={cut(text, title.text)} />
            </h2>
          )}
          <Actions
            copy={() => cut(text, title.text)}
            onRename={() => store.open(target)}
            onRemove={() => store.apply(removeLines(text, title.span))}
          />
        </div>
      )}
      {sections.map((section, index) =>
        section.heading ? (
          // A chave é o nome: uma seção nova no meio não troca as outras de lugar.
          <SectionCard
            key={`${names[index]}#${names.slice(0, index).filter((n) => n === names[index]).length}`}
            section={section}
            name={names[index]}
            index={index}
            total={sections.filter((s) => s.heading).length}
            first={sections.findIndex((s) => s.heading) === index}
          />
        ) : (
          <BlockList key="top" section={section} />
        )
      )}
    </div>
  )
}

function BlockList({ section }: { section: Section }) {
  const { text } = usePanel()
  return (
    <div className="sum-blocks">
      {section.blocks.map((block, index) => (
        <BlockGuard key={`${index}:${block.type}`} source={cut(text, block.span)}>
          <BlockView block={block} />
        </BlockGuard>
      ))}
    </div>
  )
}

function SectionCard({
  section,
  name,
  index,
  total,
  first
}: {
  section: Section
  name: string
  index: number
  total: number
  first: boolean
}) {
  const { store, text } = usePanel()
  if (!section.heading) return null
  const open = store.isOpen(name, section, first, total)
  const target = renameTarget(text, section.heading, (next) => store.renamed(name, next))
  const count = countItems(section)
  return (
    <section className="sum-section" data-section={index}>
      <div className="sum-hover">
        {store.editing?.target.id === target.id ? (
          <Editable target={target}>{null}</Editable>
        ) : (
          <button
            type="button"
            className="sum-section__toggle"
            aria-expanded={open}
            onClick={() => store.setOpen([name], !open)}
          >
            <Icon name="chevron" />
            <h3 className="sum-section__name">
              <Inline text={name} />
            </h3>
            {!open && (
              <span className="text-caption">{count === 1 ? '1 item' : `${count} itens`}</span>
            )}
          </button>
        )}
        <Actions
          copy={() => cut(text, section.span).trim()}
          onRename={() => store.open(target)}
          onRemove={() => store.apply({ ...section.span, text: '', removed: true })}
        />
      </div>
      {open && section.blocks.length > 0 && <BlockList section={section} />}
    </section>
  )
}
