// Estúdio de skills (regra S24): conversa com a IA à esquerda, o texto à direita. A IA só
// propõe; nada vai para o arquivo sem o dono ver o antes e depois e gravar.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  SKILL_MAX,
  type Project,
  type Skill,
  type SkillDraft,
  type SkillPreview,
  type SkillUsage,
  type StudioLine
} from '../../../shared/types'
import { messageOf } from '../lib/errors'
import { Button } from './ui/Button'
import { Modal } from './ui/Modal'
import { Tabs } from './ui/Tabs'

type Tab = 'text' | 'changes' | 'test'

interface Props {
  /** null = skill nova. */
  skill: Skill | null
  /** Onde a skill nova começa valendo (null = todos os projetos). */
  projectId: string | null
  onSaved(): void
  onClose(): void
}

const EMPTY: SkillDraft = { name: '', description: '', text: '' }

const equal = (a: SkillDraft, b: SkillDraft): boolean =>
  a.name === b.name && a.description === b.description && a.text === b.text

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

export function SkillStudio({ skill, projectId, onSaved, onClose }: Props) {
  const [draft, setDraft] = useState(EMPTY)
  /** O que está no arquivo; diferente do rascunho = "Não gravado". */
  const [stored, setStored] = useState(EMPTY)
  const [opened, setOpened] = useState(skill === null)
  const [others, setOthers] = useState(0)
  const [scope, setScope] = useState(projectId)
  const [projects, setProjects] = useState<Project[]>([])
  const [tab, setTab] = useState<Tab>('text')
  const [talk, setTalk] = useState<StudioLine[]>([])
  const [message, setMessage] = useState('')
  const [request, setRequest] = useState('')
  const [answer, setAnswer] = useState('')
  const [busy, setBusy] = useState<'writing' | 'testing' | 'saving' | null>(null)
  /** O texto de antes da última proposta da IA. */
  const [previous, setPrevious] = useState<SkillDraft | null>(null)
  const [preview, setPreview] = useState<SkillPreview | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [leaving, setLeaving] = useState(false)
  /** Parar ou fechar: a resposta que ainda chegar não vale mais. */
  const turn = useRef(0)
  const log = useRef<HTMLDivElement>(null)

  useEffect(() => {
    window.api.projects.list().then(
      (data) => setProjects(data.projects),
      () => undefined
    )
    if (skill) {
      window.api.studio.open(skill.id).then(
        (open) => {
          setDraft(open.draft)
          setStored(open.draft)
          setOthers(open.others)
          setScope(open.projectId)
          setOpened(true)
        },
        (err) => setError(messageOf(err))
      )
    }
    return () => {
      turn.current++
      void window.api.studio.stop()
    }
  }, [skill])

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight })
  }, [talk, busy])

  // O antes e depois sempre parte do arquivo de agora.
  useEffect(() => {
    if (tab !== 'changes') return
    let current = true
    setPreview(null)
    window.api.studio.preview(skill?.id ?? null, draft).then(
      (next) => current && setPreview(next),
      (err) => current && setError(messageOf(err))
    )
    return () => {
      current = false
    }
  }, [tab, draft, skill])

  const unsaved = opened && !equal(draft, stored)
  const tooBig = draft.text.length > SKILL_MAX
  const ready = opened && !busy && unsaved && !tooBig && !!draft.name.trim() && !!draft.text.trim()

  const edit = (patch: Partial<SkillDraft>): void => {
    setDraft((now) => ({ ...now, ...patch }))
    setNotice(null)
    setFailed(false)
  }

  const askAi = async <T,>(kind: 'writing' | 'testing', work: () => Promise<T>): Promise<T | null> => {
    const mine = ++turn.current
    setBusy(kind)
    setError(null)
    try {
      const result = await work()
      return mine === turn.current ? result : null
    } catch (err) {
      if (mine === turn.current) setError(messageOf(err))
      return null
    } finally {
      if (mine === turn.current) setBusy(null)
    }
  }

  const stop = (): void => {
    turn.current++
    setBusy(null)
    void window.api.studio.stop()
  }

  const send = async (): Promise<void> => {
    const text = message.trim()
    if (!text || busy || !opened) return
    const next: StudioLine[] = [...talk, { who: 'owner', text }]
    setTalk(next)
    setMessage('')
    const result = await askAi('writing', () => window.api.studio.propose(draft, next))
    if (!result) return
    const changed = result.draft && !equal(result.draft, draft)
    setTalk([
      ...next,
      { who: 'ai', text: result.reply || (changed ? 'Mudei o texto.' : 'Não mudei nada.') }
    ])
    if (result.draft && changed) {
      setPrevious(draft)
      setDraft(result.draft)
      setTab('text')
      setNotice('A IA mudou o texto.')
      setFailed(false)
    }
  }

  const test = async (): Promise<void> => {
    if (!request.trim() || !draft.text.trim() || busy) return
    setAnswer('')
    const result = await askAi('testing', () => window.api.studio.test(draft, request))
    if (result) setAnswer(result)
  }

  const save = async (): Promise<void> => {
    if (!preview || !ready) return
    setBusy('saving')
    setError(null)
    try {
      const result = await window.api.studio.save(skill?.id ?? null, scope, draft, preview.seen)
      if ('changed' in result) {
        setPreview(result.changed)
        setError('O arquivo mudou enquanto você editava. Veja de novo antes de gravar.')
        return
      }
      onSaved()
      onClose()
    } catch (err) {
      setFailed(true)
      setError(`Não deu para gravar: ${messageOf(err).replace(/\.$/, '')}. O seu texto continua aqui.`)
    } finally {
      setBusy(null)
    }
  }

  const close = (): void => {
    if (unsaved && !leaving) setLeaving(true)
    else if (leaving) setLeaving(false)
    else onClose()
  }

  const sendOnEnter = (run: () => Promise<void>) => (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    void run()
  }

  const place = projects.find((p) => p.id === scope)?.name ?? 'Este projeto'
  const footer = leaving ? (
    <>
      <span className="studio__leaving">Fechar sem gravar? As mudanças se perdem.</span>
      <Button onClick={onClose}>Fechar sem gravar</Button>
      <Button variant="accent" onClick={() => setLeaving(false)}>
        Continuar editando
      </Button>
    </>
  ) : tab === 'changes' ? (
    <>
      {failed && (
        <Button onClick={() => void navigator.clipboard.writeText(draft.text)}>Copiar texto</Button>
      )}
      <Button onClick={() => setTab('text')}>Cancelar</Button>
      <Button variant="accent" disabled={!ready || !preview} onClick={() => void save()}>
        {skill ? 'Gravar mudanças' : 'Gravar'}
      </Button>
    </>
  ) : (
    <Button variant="accent" disabled={!ready} onClick={() => setTab('changes')}>
      Gravar
    </Button>
  )

  return (
    <Modal
      title={skill ? `Melhorar "${skill.name}"` : 'Nova skill'}
      className="modal--wide"
      onClose={close}
      footer={footer}
    >
      <div className="studio">
        <section className="studio__talk" aria-label="Conversa com a IA">
          <div className="studio__log" ref={log} aria-live="polite">
            <p className="bubble">
              {skill
                ? 'O que você quer mudar nesta skill?'
                : 'O que esta skill deve fazer? Dê um exemplo de pedido, se puder.'}
            </p>
            {talk.map((line, index) => (
              <p key={index} className={`bubble ${line.who === 'owner' ? 'bubble--user' : ''}`}>
                {line.text}
              </p>
            ))}
            {busy === 'writing' && <p className="text-caption">Escrevendo…</p>}
          </div>
          <textarea
            className="field"
            rows={3}
            aria-label="Mensagem para a IA"
            placeholder="Escreva aqui"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            onKeyDown={sendOnEnter(send)}
          />
          {busy === 'writing' ? (
            <Button onClick={stop}>Parar</Button>
          ) : (
            <Button disabled={!message.trim() || !!busy || !opened} onClick={() => void send()}>
              Enviar
            </Button>
          )}
        </section>

        <section className="studio__skill" aria-label="A skill">
          {error && (
            <p className="notice" role="alert">
              {error}
            </p>
          )}
          <div className="studio__fields">
            <input
              className="field"
              aria-label="Nome da skill"
              placeholder="Nome"
              maxLength={80}
              value={draft.name}
              readOnly={busy !== null || !opened}
              onChange={(event) => edit({ name: event.target.value })}
            />
            {unsaved && <span className="text-caption">Não gravado</span>}
          </div>
          <input
            className="field"
            aria-label="Quando usar a skill"
            placeholder="Quando usar, em uma ou duas frases"
            value={draft.description}
            readOnly={busy !== null || !opened}
            onChange={(event) => edit({ description: event.target.value })}
          />
          <div className="studio__fields">
            <span className="text-caption">Vale em:</span>
            {skill ? (
              <span className="text-caption">{scope === null ? 'Todos os projetos' : place}</span>
            ) : (
              <span className="select">
                <select
                  aria-label="Vale em"
                  value={scope ?? ''}
                  disabled={busy !== null}
                  onChange={(event) => setScope(event.target.value || null)}
                >
                  <option value="">Todos os projetos</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </span>
            )}
          </div>
          {others > 0 && (
            <p className="text-caption">
              Esta skill tem mais {count(others, 'arquivo', 'arquivos')}. Aqui você muda só o texto
              principal.
            </p>
          )}
          <Tabs<Tab>
            label="Partes da skill"
            tabs={[
              { id: 'text', label: 'Texto' },
              { id: 'changes', label: 'O que muda' },
              { id: 'test', label: 'Testar' }
            ]}
            active={tab}
            onChange={setTab}
          />

          {tab === 'text' && (
            <>
              {notice && (
                <div className="studio__fields" role="status">
                  <span className="text-caption">{notice}</span>
                  {previous && (
                    <Button
                      disabled={busy !== null}
                      onClick={() => {
                        setDraft(previous)
                        setPrevious(null)
                        setNotice(null)
                      }}
                    >
                      Voltar ao anterior
                    </Button>
                  )}
                </div>
              )}
              <textarea
                className="field studio__text"
                aria-label="Texto da skill"
                value={draft.text}
                readOnly={busy !== null || !opened}
                onChange={(event) => edit({ text: event.target.value })}
              />
              {tooBig && (
                <p className="notice" role="alert">
                  O texto passou de 200 mil caracteres. Encurte para gravar.
                </p>
              )}
            </>
          )}
          {tab === 'changes' && preview && (
            <Changes preview={preview} isNew={!skill} unsaved={unsaved} />
          )}
          {tab === 'test' && (
            <>
              <textarea
                className="field"
                rows={3}
                aria-label="Pedido de exemplo"
                placeholder="Escreva um pedido como você escreveria a um agente"
                value={request}
                onChange={(event) => setRequest(event.target.value)}
              />
              <p className="text-caption">
                Roda no Claude, sem ferramentas e sem os seus arquivos. Gasta do seu limite.
              </p>
              <div className="studio__fields">
                <Button
                  disabled={busy !== null || !request.trim() || !draft.text.trim()}
                  onClick={() => void test()}
                >
                  {busy === 'testing' ? 'Testando…' : 'Testar'}
                </Button>
                {busy === 'testing' && <Button onClick={stop}>Parar</Button>}
              </div>
              {answer && (
                <p className="bubble studio__answer" role="status">
                  {answer}
                </p>
              )}
            </>
          )}
        </section>
      </div>
    </Modal>
  )
}

const MARK = { same: ' ', in: '+', out: '−' }

function Changes({
  preview,
  isNew,
  unsaved
}: {
  preview: SkillPreview
  isNew: boolean
  unsaved: boolean
}) {
  return (
    <>
      {preview.hidden > 0 && (
        <p className="notice" role="alert">
          {preview.hidden === 1
            ? 'Há 1 caractere escondido, marcado no texto.'
            : `Há ${preview.hidden} caracteres escondidos, marcados no texto.`}
        </p>
      )}
      {!isNew && <Usage usage={preview.usage} />}
      {!unsaved && <p className="text-caption">Nada mudou ainda.</p>}
      <div className="diff" tabIndex={0} role="group" aria-label="Antes e depois">
        {preview.lines.map((line, index) => (
          <div key={index} className={`diff__line diff__line--${line.kind}`}>
            <span
              className="diff__mark"
              role="img"
              aria-label={line.kind === 'in' ? 'Entra' : line.kind === 'out' ? 'Sai' : undefined}
              aria-hidden={line.kind === 'same'}
            >
              {MARK[line.kind]}
            </span>
            <span>{line.text}</span>
          </div>
        ))}
      </div>
    </>
  )
}

function Usage({ usage }: { usage: SkillUsage }) {
  const { projects, agents, automations } = usage
  if (projects + agents.length + automations.length === 0) {
    return <p className="text-caption">Ninguém usa esta skill ainda.</p>
  }
  const bypass = agents.filter((agent) => agent.bypass).length
  return (
    <>
      {bypass > 0 && (
        <p className="notice" role="alert">
          {bypass === 1
            ? '1 agente com bypass segue esta skill.'
            : `${bypass} agentes com bypass seguem esta skill.`}{' '}
          Leia o texto antes de gravar.
        </p>
      )}
      <details className="studio__usage">
        <summary>
          Usada por: {count(projects, 'projeto', 'projetos')},{' '}
          {count(agents.length, 'agente', 'agentes')},{' '}
          {count(automations.length, 'automação', 'automações')}
        </summary>
        <ul>
          {agents.map((agent, index) => (
            <li key={index}>
              {agent.name}, em {agent.project}
              {agent.bypass && ' · tem bypass'}
            </li>
          ))}
          {automations.map((automation, index) => (
            <li key={index}>
              Automação {automation.name}, em {automation.project}
            </li>
          ))}
        </ul>
      </details>
    </>
  )
}
