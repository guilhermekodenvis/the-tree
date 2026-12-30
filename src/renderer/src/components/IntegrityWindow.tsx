// Conferir o que dá poder (S21). Dois casos na mesma janela: a primeira abertura da 0.1.8 (quem é
// CEO, quem tem bypass, skills de fora) e o que mudou por fora do app. A faixa do topo lembra.
import { useEffect, useMemo, useRef, useState } from 'react'
import { startsMarked, type OffPower } from '../../../shared/integrity'
import { closeReview, openReview, useOffLoaded, useOffPowers, useReviewOpen } from '../hooks/useIntegrity'
import { messageOf } from '../lib/errors'
import { Button } from './ui/Button'
import { Icon } from './ui/Icon'
import { Modal } from './ui/Modal'

const GROUPS = [
  { kind: 'ceo', label: 'CEO:', hint: 'Envia a outros agentes e cria agentes sem pedir a você.' },
  { kind: 'bypass', label: 'Com bypass:', hint: 'Altera arquivos e roda comandos sem perguntar.' },
  { kind: 'webhook', label: 'Chamadas de fora:', hint: 'Outro sistema roda estas automações pela internet.' },
  { kind: 'skill', label: 'Skills de fora do projeto:', hint: '' }
] as const

/** Acima disto, os nomes entram atrás de "mais n". */
const MANY = 12
const FAILED = 'Não deu para gravar. Continua desligado. Tente de novo.'
const AGAIN = 'Mudou de novo agora. Veja antes de aceitar.'

const usable = (o: OffPower): boolean => !o.broken && !(o.kind === 'skill' && (o.fileMissing || o.folderMissing))

/** `order`: projetos com aba aberta primeiro. */
export function IntegrityReview({ order }: { order: string[] }) {
  const items = useOffPowers()
  const loaded = useOffLoaded()
  const open = useReviewOpen()
  const first = items.filter((o) => o.first && !o.quiet)
  const outside = items.filter((o) => !o.first && !o.quiet)
  // Na primeira abertura a janela aparece sozinha, uma vez.
  const greeted = useRef(false)
  useEffect(() => {
    if (!loaded || greeted.current) return
    greeted.current = true
    if (first.length > 0) openReview()
  }, [loaded, first.length])

  const projects = new Set(first.map((o) => o.projectId)).size
  const banner =
    first.some((o) => o.lost)
      ? 'O registro de segurança sumiu. CEO, bypass, skills e chamadas de fora estão desligados até você confirmar de novo.'
      : first.length > 0
      ? `Falta conferir ${projects} ${projects === 1 ? 'projeto' : 'projetos'}. CEO, bypass e skills de fora ${projects === 1 ? 'dele' : 'deles'} estão desligados.`
      : outside.length === 1
        ? 'Algo mudou por fora do The Tree. 1 item ficou desligado.'
        : `Algo mudou por fora do The Tree. ${outside.length} itens ficaram desligados.`
  return (
    <>
      {first.length + outside.length > 0 && (
        <div className="update-banner" role="status">
          <Icon name="shield" />
          <span className="update-banner__text">{banner}</span>
          <Button variant="accent" onClick={() => openReview()}>
            Conferir
          </Button>
        </div>
      )}
      {open && <Review items={items} order={order} wanted={open.key} />}
    </>
  )
}

function Review({
  items,
  order,
  wanted
}: {
  items: OffPower[]
  order: string[]
  wanted: string | null
}) {
  const chosen = items.find((o) => o.key === wanted)
  const isFirst = chosen ? chosen.first : items.some((o) => o.first && !o.quiet)
  const shown = items.filter((o) => o.first === isFirst && (!o.quiet || o.key === wanted))
  // Os projetos desta janela ficam nela depois de confirmados, recolhidos.
  const [seen, setSeen] = useState<{ id: string | null; name: string }[]>([])
  useEffect(() => {
    if (!isFirst) return
    setSeen((now) => {
      const more = shown.filter((o) => !now.some((p) => p.id === o.projectId))
      if (more.length === 0) return now
      const next = [...now]
      for (const o of more) {
        if (!next.some((p) => p.id === o.projectId)) next.push({ id: o.projectId, name: o.project })
      }
      const at = (id: string | null): number => (id && order.includes(id) ? order.indexOf(id) : 1e6)
      return next.sort((a, b) => at(a.id) - at(b.id))
    })
  }, [shown, isFirst, order])
  // Continua dizendo o motivo depois que o último item é confirmado.
  const lost = useRef(false)
  if (shown.some((o) => o.lost)) lost.current = true
  const [result, setResult] = useState<Record<string, number>>({})

  if (!isFirst && seen.length === 0) {
    return (
      <Modal
        title="Mudou por fora do The Tree"
        className="modal--wide"
        onClose={closeReview}
        footer={<Button onClick={closeReview}>{shown.length === 0 ? 'Fechar' : 'Depois'}</Button>}
      >
        <div className="review">
          {shown.length === 0 ? (
            <p role="status">Tudo conferido.</p>
          ) : (
            <>
              <p>
                Pode ter sido um agente, outro programa ou você, mexendo nos arquivos. Aceite só o que
                reconhecer. O que ficar desligado não é apagado.
              </p>
              {shown.length > 5 && (
                <p className="text-caption">
                  Se você acabou de voltar uma cópia dos dados, isto é esperado.
                </p>
              )}
              {[...shown]
                .sort((a, b) => Number(b.key === wanted) - Number(a.key === wanted))
                .map((o) => (
                  <Change key={o.key} item={o} />
                ))}
            </>
          )}
        </div>
      </Modal>
    )
  }

  const left = seen.filter((p) => shown.some((o) => o.projectId === p.id))
  return (
    <Modal
      title="Confira quem tem poder"
      className="modal--wide"
      onClose={closeReview}
      footer={
        <Button variant={left.length === 0 ? 'accent' : undefined} onClick={closeReview}>
          {left.length === 0 ? 'Fechar' : 'Depois'}
        </Button>
      }
    >
      <div className="review">
        <p>
          {lost.current
            ? 'O registro de segurança sumiu: ele pode ter sido apagado por um agente ou por outro programa. Confirme de novo o que você mesmo ligou.'
            : 'Esta versão passa a avisar quando algo muda por fora do app. Para começar, confirme o que você mesmo ligou.'}
        </p>
        <p>O que você não confirmar fica desligado. Nada é apagado.</p>
        {seen.map((p) => {
          const mine = shown.filter((o) => o.projectId === p.id)
          return mine.length === 0 ? (
            <div key={p.id} className="review__item review__done" role="status">
              <Icon name="check" />
              <strong>{p.name}</strong>
              <span className="text-caption">
                Confirmado
                {result[p.id ?? ''] ? ` · ${result[p.id ?? '']} ${result[p.id ?? ''] === 1 ? 'desligado' : 'desligados'}` : ''}
              </span>
            </div>
          ) : (
            <ProjectPowers
              key={p.id}
              name={p.name}
              items={mine}
              onDone={(off) => setResult((now) => ({ ...now, [p.id ?? '']: off }))}
            />
          )
        })}
        {left.length === 0 && <p role="status">Tudo conferido.</p>}
      </div>
    </Modal>
  )
}

/** Um projeto na primeira abertura: os nomes à vista, e um clique para o que está marcado. */
function ProjectPowers({
  name,
  items,
  onDone
}: {
  name: string
  items: OffPower[]
  onDone(off: number): void
}) {
  const [choice, setChoice] = useState<Record<string, boolean>>({})
  const [all, setAll] = useState(items.length <= MANY)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const on = (o: OffPower): boolean => usable(o) && (choice[o.key] ?? startsMarked(o))
  const marked = items.filter(on)
  const visible = useMemo(() => (all ? items : items.slice(0, MANY)), [all, items])

  const confirm = async (yes: OffPower[]): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      for (const o of yes) {
        const answer = await window.api.integrity.accept(o.key, o.print)
        if (!answer.ok) {
          setError(answer.why === 'changed' ? AGAIN : FAILED)
          return
        }
      }
      const no = items.filter((o) => !yes.includes(o))
      onDone(no.length)
      for (const o of no) await window.api.integrity.keepOff(o.key, o.print)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="review__item" aria-label={name}>
      <h3 className="review__title">{name}</h3>
      {items.some((o) => o.folderMissing) && (
        <p className="notice">
          A pasta deste projeto não foi encontrada. As skills de fora ficam desligadas.
        </p>
      )}
      {GROUPS.map(({ kind, label, hint }) => {
        const mine = visible.filter((o) => o.kind === kind)
        if (mine.length === 0) return null
        return (
          <div key={kind} role="group" aria-label={label}>
            <div className="review__label">
              {label} {hint && <span className="text-caption">{hint}</span>}
            </div>
            <div className={kind === 'skill' ? 'review__skills' : 'review__names'}>
              {mine.map((o) => (
                <div key={o.key}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={on(o)}
                      disabled={!usable(o) || busy}
                      onChange={(e) => setChoice((now) => ({ ...now, [o.key]: e.target.checked }))}
                    />
                    <span className="review__name">
                      {o.name}
                      {o.file && <span className="text-caption text-mono"> · {o.file}</span>}
                    </span>
                  </label>
                  {o.kind === 'skill' && <SkillLine item={o} />}
                </div>
              ))}
            </div>
          </div>
        )
      })}
      {!all && (
        <button type="button" className="link" onClick={() => setAll(true)}>
          mais {items.length - MANY}
        </button>
      )}
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      <div className="review__actions">
        <Button
          variant="accent"
          disabled={busy || !all || marked.length === 0}
          onClick={() => void confirm(marked)}
        >
          {marked.length === items.length ? 'Confirmar tudo deste projeto' : 'Confirmar os marcados'}
        </Button>
        <Button disabled={busy} onClick={() => void confirm([])}>
          Deixar tudo desligado
        </Button>
      </div>
    </section>
  )
}

function SkillLine({ item }: { item: OffPower }) {
  const [text, setText] = useState<string | null>(null)
  if (item.fileMissing) return <p className="text-caption">O arquivo não existe mais.</p>
  return (
    <>
      <p className="text-caption">
        {item.byAgent && 'Adicionada por um agente. Leia antes de marcar. '}
        <button
          type="button"
          className="link"
          onClick={() => {
            if (text !== null) return setText(null)
            window.api.integrity.skillText(item.key).then(setText, (err) => setText(messageOf(err)))
          }}
        >
          {text === null ? 'Ver o texto' : 'Fechar o texto'}
        </button>
      </p>
      {text !== null && (
        <pre className="review__text" tabIndex={0}>
          {text}
        </pre>
      )}
    </>
  )
}

/** Um item que mudou por fora: antes, agora, o que ficou desligado e a decisão. */
function Change({ item }: { item: OffPower }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const shown = useRef(item.print)
  useEffect(() => {
    if (shown.current === item.print) return
    shown.current = item.print
    setError(AGAIN)
  }, [item.print])

  const run = (work: () => Promise<string | null>): void => {
    setBusy(true)
    setError(null)
    work()
      .then(setError, (err) => setError(messageOf(err)))
      .finally(() => setBusy(false))
  }
  return (
    <section className="review__item" aria-label={item.what}>
      <h3 className="review__title">{item.what}</h3>
      <p className="text-caption">
        {item.project && `${item.project} · `}Ficou desligado: {item.effect}.
      </p>
      {item.broken ? (
        <p className="notice">Não deu para ler este item. Ele fica desligado.</p>
      ) : (
        <div className="review__change">
          <div>
            <div className="review__label">Antes</div>
            <pre className="review__text" tabIndex={0}>
              {item.before ?? 'O valor de antes não está guardado.'}
            </pre>
          </div>
          <div>
            <div className="review__label">Agora</div>
            <pre className="review__text" tabIndex={0}>
              {item.lines.length === 0
                ? item.now
                : item.lines
                    .filter((line) => line.kind !== 'out')
                    .map((line, i) => (
                      <span key={i} className={line.kind === 'in' ? 'review__new' : undefined}>
                        {line.text}
                        {'\n'}
                      </span>
                    ))}
            </pre>
          </div>
        </div>
      )}
      {item.kind === 'skill' && <SkillLine item={item} />}
      {item.kind === 'run' && (
        <p className="text-caption">
          Aceitar não aprova a execução: o pedido de aprovação volta, com os passos de agora.
        </p>
      )}
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      <div className="review__actions">
        <Button
          disabled={busy || !usable(item)}
          onClick={() =>
            run(async () => {
              const answer = await window.api.integrity.accept(item.key, item.print)
              return answer.ok ? null : answer.why === 'changed' ? AGAIN : FAILED
            })
          }
        >
          Aceitar a mudança
        </Button>
        <Button
          variant="accent"
          disabled={busy}
          onClick={() =>
            run(async () => {
              await window.api.integrity.keepOff(item.key, item.print)
              return null
            })
          }
        >
          Manter desligado
        </Button>
      </div>
    </section>
  )
}
