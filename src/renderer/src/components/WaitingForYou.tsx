// "Esperando você", na barra de título: quem espera uma resposta, em todos os projetos e
// chats rápidos, e as respostas que você ainda não viu. A lista SÓ LEVA ao lugar: não se
// responde nem se autoriza por ela, porque a decisão é tomada com o pedido inteiro à vista.
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  since,
  WAITING_TYPE,
  waitingLabel,
  waitingRows,
  type PendingApproval,
  type WaitingRow
} from '../../../shared/activity'
import { QUICK_PROJECT_ID, type Project } from '../../../shared/types'
import { useActivity } from '../lib/activity'
import { Button } from './ui/Button'
import { FloatingMenu } from './ui/FloatingMenu'

const PAGE = 20
/** De quanto em quanto tempo o "há 5 min" é refeito com a lista aberta. */
const CLOCK_MS = 30_000

function useApprovals(): PendingApproval[] {
  const [list, setList] = useState<PendingApproval[]>([])
  useEffect(() => {
    let last = 0
    const load = (): void => {
      const mine = ++last
      window.api.automations
        .waiting()
        // Uma resposta atrasada não passa por cima da mais nova.
        .then((next) => mine === last && setList(next))
        .catch(() => undefined)
    }
    load()
    return window.api.automations.onChanged(load)
  }, [])
  return list
}

/** Nome das conversas dos projetos da lista, lidos só com ela aberta. */
function useNames(projectIds: string[], open: boolean): Map<string, string> {
  const [names, setNames] = useState(new Map<string, string>())
  const wanted = [...new Set(projectIds)].sort().join('\n')
  useEffect(() => {
    if (!open || !wanted) return
    let stale = false
    for (const id of wanted.split('\n')) {
      window.api.conversations
        .list(id)
        .then((list) => {
          if (!stale) setNames((now) => new Map([...now, ...list.map((c) => [c.id, c.name] as const)]))
        })
        .catch(() => undefined)
    }
    return () => {
      stale = true
    }
  }, [open, wanted])
  return names
}

interface Props {
  projects: Project[]
  /** Leva à conversa ou à execução. Falso = ela não existe mais. */
  onOpen(row: WaitingRow): Promise<boolean>
}

export function WaitingForYou({ projects, onOpen }: Props) {
  const anchor = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)
  const [shown, setShown] = useState(PAGE)
  /** Linhas que levaram a uma conversa que não existe mais. */
  const [gone, setGone] = useState<string[]>([])
  const [now, setNow] = useState(Date.now())
  const activity = useActivity()
  const approvals = useApprovals()

  const { waiting, answers } = useMemo(() => {
    const rows = waitingRows(activity, approvals)
    const still = (row: WaitingRow): boolean => !gone.includes(row.key)
    return { waiting: rows.waiting.filter(still), answers: rows.answers.filter(still) }
  }, [activity, approvals, gone])
  const names = useNames(
    [...waiting, ...answers].filter((r) => r.conversation).map((r) => r.projectId),
    open
  )
  const label = waitingLabel(waiting.length, answers.length)

  useEffect(() => {
    if (!open) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_MS)
    return () => window.clearInterval(timer)
  }, [open, activity, approvals])

  const go = async (row: WaitingRow): Promise<void> => {
    if (await onOpen(row)) setOpen(false)
    else setGone((keys) => [...keys, row.key])
  }

  const line = (row: WaitingRow) => {
    const project =
      row.projectId === QUICK_PROJECT_ID
        ? 'Chat rápido'
        : projects.find((p) => p.id === row.projectId)?.name
    const name = row.run?.name ?? names.get(row.conversation?.id ?? '') ?? ''
    const details = [
      row.type === 'answer' ? null : WAITING_TYPE[row.type],
      row.at === undefined ? null : since(row.at, now)
    ]
    return (
      <button key={row.key} type="button" className="popover__item" onClick={() => void go(row)}>
        <span className="card__body">
          <span className="truncate">
            <span className="popover__item-name">{name}</span>{' '}
            <span className="text-caption">{project}</span>
          </span>
          <span className="text-caption">{details.filter(Boolean).join(' · ')}</span>
        </span>
      </button>
    )
  }

  const rest = Math.max(0, shown - waiting.length)
  return (
    <span ref={anchor} className="waiting">
      {label && (
        <button
          type="button"
          className={`waiting__label ${waiting.length > 0 ? 'waiting__label--now' : ''}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            setShown(PAGE)
            setGone([])
            setOpen(!open)
          }}
        >
          {label}
        </button>
      )}
      {open && (
        <FloatingMenu
          anchor={anchor}
          align="end"
          role="dialog"
          label="Esperando você"
          className="waiting__list"
          onClose={() => setOpen(false)}
        >
          <h2 className="popover__title">Esperando você</h2>
          {gone.length > 0 && (
            <p className="popover__hint" role="alert">
              Esta conversa não existe mais.
            </p>
          )}
          {waiting.length === 0 && <p className="popover__hint">Ninguém espera você.</p>}
          {waiting.slice(0, shown).map(line)}
          {rest > 0 && answers.length > 0 && <h2 className="popover__title">Respostas novas</h2>}
          {answers.slice(0, rest).map(line)}
          {waiting.length + answers.length > shown && (
            <Button onClick={() => setShown((n) => n + PAGE)}>Mostrar mais</Button>
          )}
        </FloatingMenu>
      )}
    </span>
  )
}
