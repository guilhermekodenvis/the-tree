// Janela "Pesquisar" (Ctrl+K): nome e texto das conversas de todos os projetos e dos chats
// rápidos. Pergunta a um projeto por vez, então os resultados entram conforme chegam. O que
// foi pesquisado some ao fechar.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { fold, SEARCH_MIN, type Marked, type SearchHit, type SearchResult } from '../../../shared/search'
import { QUICK_PROJECT_ID, type Project } from '../../../shared/types'
import { Button, IconButton } from './ui/Button'

const PAGE = 20
/** Espera a pessoa parar de digitar. */
const TYPING_MS = 150

interface Props {
  projects: Project[]
  /** Leva à conversa; `item` null = ao fim dela. Falso = ela não existe mais. */
  onOpen(projectId: string, conversationId: string, item: string | null): Promise<boolean>
  onClose(): void
}

function Mark({ text }: { text: Marked }) {
  return (
    <>
      {text.before}
      <mark className="search__mark">{text.match}</mark>
      {text.after}
    </>
  )
}

export function SearchWindow({ projects, onOpen, onClose }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [term, setTerm] = useState('')
  /** O termo a que `results` responde. */
  const [asked, setAsked] = useState('')
  const [results, setResults] = useState<SearchResult[]>([])
  const [failed, setFailed] = useState(0)
  const [busy, setBusy] = useState(false)
  const [shown, setShown] = useState(PAGE)
  const [gone, setGone] = useState(false)
  const names = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects])
  const where = useRef<string[]>([])
  where.current = [...projects.map((p) => p.id), QUICK_PROJECT_ID]

  useEffect(() => {
    const clean = term.trim()
    if (fold(clean).length < SEARCH_MIN) {
      setAsked('')
      setResults([])
      setBusy(false)
      return
    }
    let stale = false
    setBusy(true)
    const timer = window.setTimeout(async () => {
      let first = true
      for (const projectId of where.current) {
        const page = await window.api.conversations
          .search(projectId, clean)
          .catch(() => ({ results: [], failed: 1 }))
        if (stale) return
        const start = first
        first = false
        // A resposta do termo anterior fica até a primeira do novo, para a lista não piscar.
        setResults((now) => (start ? page.results : [...now, ...page.results]))
        setFailed((now) => (start ? page.failed : now + page.failed))
        setAsked(clean)
        if (start) {
          setShown(PAGE)
          setGone(false)
        }
      }
      setBusy(false)
    }, TYPING_MS)
    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [term])

  const sorted = useMemo(
    () =>
      [...results].sort(
        (a, b) => Number(!a.nameMatch) - Number(!b.nameMatch) || b.updatedAt - a.updatedAt
      ),
    [results]
  )

  const open = async (result: SearchResult, hit?: SearchHit): Promise<void> => {
    const item = hit ? `${hit.kind}-${hit.itemId}` : null
    if (await onOpen(result.projectId, result.conversationId, item)) onClose()
    else setGone(true)
  }

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.stopPropagation()
      onClose()
      return
    }
    const rows = [...(box.current?.querySelectorAll<HTMLElement>('[data-result]') ?? [])]
    const at = rows.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'Enter' && at === -1 && document.activeElement === input.current) {
      event.preventDefault()
      rows[0]?.click()
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      rows[Math.min(at + 1, rows.length - 1)]?.focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (at <= 0) input.current?.focus()
      else rows[at - 1].focus()
    } else if (event.key === 'Tab') {
      // O Tab não sai da janela.
      const all = [...(box.current?.querySelectorAll<HTMLElement>('input, button') ?? [])]
      const edge = event.shiftKey ? all[0] : all[all.length - 1]
      if (document.activeElement === edge) {
        event.preventDefault()
        ;(event.shiftKey ? all[all.length - 1] : all[0]).focus()
      }
    }
  }

  return (
    <div
      className="modal-backdrop modal-backdrop--top"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={box}
        className="modal search"
        role="dialog"
        aria-modal="true"
        aria-label="Pesquisar"
        onKeyDown={onKeyDown}
      >
        <header className="modal__header">
          <h2 className="modal__title">Pesquisar</h2>
          <IconButton icon="dismiss" label="Fechar" onClick={onClose} />
        </header>
        <div className="search__field">
          <input
            ref={input}
            className="field"
            type="text"
            autoFocus
            spellCheck={false}
            value={term}
            placeholder="Nome ou trecho de uma conversa"
            aria-label="Nome ou trecho de uma conversa"
            onChange={(event) => setTerm(event.target.value)}
          />
        </div>
        <div className="modal__body search__body">
          {gone && (
            <p className="notice" role="alert">
              Esta conversa não existe mais.
            </p>
          )}
          {!busy && !asked && (
            <p className="text-caption">Procura em todos os projetos e nos chats rápidos.</p>
          )}
          {sorted.slice(0, shown).map((result) => (
            <section key={result.conversationId} className="search__result">
              <button
                type="button"
                data-result
                className="search__row search__row--name"
                onClick={() => void open(result)}
              >
                <span className="search__name truncate">
                  {result.nameMatch ? <Mark text={result.nameMatch} /> : result.name}
                </span>
                <span className="text-caption truncate">
                  {result.projectId === QUICK_PROJECT_ID ? 'Chat rápido' : names.get(result.projectId)}
                </span>
              </button>
              {result.hits.map((hit) => (
                <button
                  key={`${hit.kind}-${hit.itemId}`}
                  type="button"
                  data-result
                  className="search__row search__hit"
                  onClick={() => void open(result, hit)}
                >
                  <span className="search__who">{hit.kind === 'user' ? 'Você' : result.agent}: </span>
                  <Mark text={hit} />
                </button>
              ))}
              {result.more > 0 && (
                <p className="text-caption search__more">mais {result.more} nesta conversa</p>
              )}
            </section>
          ))}
          <div role="status">
            {busy ? (
              <p className="text-caption">Procurando…</p>
            ) : (
              asked && sorted.length === 0 && <p>Nada encontrado para "{asked}".</p>
            )}
          </div>
          {sorted.length > shown && (
            <Button onClick={() => setShown((n) => n + PAGE)}>Mostrar mais</Button>
          )}
          {!busy && asked && failed > 0 && (
            <p className="text-caption">
              {failed === 1 ? 'Não deu para ler 1 conversa.' : `Não deu para ler ${failed} conversas.`}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
