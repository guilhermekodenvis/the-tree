// Equipe pronta (regra S28): salvar os agentes do projeto como modelo, e criar agentes a partir
// de um modelo. O modelo não leva CEO, bypass, chaves nem conversas.
import { useEffect, useState } from 'react'
import { agentName } from '../../../shared/agents'
import { TEAM_MAX, type Team, type TeamDraftMember, type TeamPlanMember } from '../../../shared/types'
import { messageOf } from '../lib/errors'
import { Button, IconButton } from './ui/Button'
import { Modal } from './ui/Modal'

const LEFT_OUT = 'A equipe não leva CEO, bypass, chaves nem conversas.'
const TOO_MANY = `Uma equipe tem no máximo ${TEAM_MAX} agentes.`

const toggled = <T,>(set: Set<T>, value: T): Set<T> => {
  const next = new Set(set)
  if (!next.delete(value)) next.add(value)
  return next
}

function Problem({ text }: { text: string | null }) {
  return text ? (
    <p className="notice" role="alert">
      {text}
    </p>
  ) : null
}

export function SaveTeam({ projectId, onClose }: { projectId: string; onClose(): void }) {
  const [members, setMembers] = useState<TeamDraftMember[]>([])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [read, setRead] = useState<Set<string>>(new Set())
  const [open, setOpen] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    window.api.teams.draft(projectId).then(
      (list) => {
        setMembers(list)
        setPicked(new Set(list.slice(0, TEAM_MAX).map((m) => m.conversationId)))
      },
      (err) => setError(messageOf(err))
    )
  }, [projectId])

  const chosen = members.filter((m) => picked.has(m.conversationId))
  const left = chosen.filter(
    (m) => (m.instructions.trim() || m.hidden > 0) && !read.has(m.conversationId)
  ).length
  const ready = name.trim() && chosen.length > 0 && chosen.length <= TEAM_MAX && left === 0

  const save = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      await window.api.teams.save(
        projectId,
        name,
        chosen.map(({ conversationId, instructions }) => ({ conversationId, instructions }))
      )
      onClose()
    } catch (err) {
      setError(messageOf(err))
      setSaving(false)
    }
  }

  return (
    <Modal
      title="Salvar esta equipe"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="accent" disabled={!ready || saving} onClick={() => void save()}>
            Salvar equipe
          </Button>
        </>
      }
    >
      <div className="team">
        <Problem text={error} />
        <input
          className="field"
          aria-label="Nome da equipe"
          placeholder="Nome da equipe"
          maxLength={80}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <p>Leia as instruções antes de salvar: elas vão para outros projetos.</p>
        <p className="text-caption">{LEFT_OUT}</p>
        {chosen.length > TEAM_MAX && <Problem text={TOO_MANY} />}
        <ul className="team__list">
          {members.map((m) => {
            const { conversationId: id } = m
            const shown = open === id
            const has = m.instructions.trim() !== '' || m.hidden > 0
            return (
              <li key={id} className="team__member">
                <div className="team__row">
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={picked.has(id)}
                      onChange={() => setPicked((now) => toggled(now, id))}
                    />
                    <span className={`dot dot--${m.agent}`} />
                    {m.name}
                  </label>
                  {has ? (
                    <Button
                      aria-expanded={shown}
                      onClick={() => {
                        setOpen(shown ? null : id)
                        setRead((now) => new Set(now).add(id))
                      }}
                    >
                      {shown ? 'Fechar' : read.has(id) ? 'Instruções lidas' : 'Ler instruções'}
                    </Button>
                  ) : (
                    <span className="text-caption">Sem instruções</span>
                  )}
                </div>
                {shown && (
                  <>
                    {m.marked !== null && (
                      <>
                        <Problem
                          text={`${m.hidden === 1 ? 'Há 1 caractere escondido, marcado' : `Há ${m.hidden} caracteres escondidos, marcados`} no texto abaixo. Eles não vão para a equipe.`}
                        />
                        <p className="team__marked">{m.marked}</p>
                      </>
                    )}
                    <textarea
                      className="field"
                      rows={8}
                      aria-label={`Instruções de ${m.name}, só na equipe`}
                      value={m.instructions}
                      maxLength={10_000}
                      onChange={(event) => {
                        const instructions = event.target.value
                        setMembers((now) =>
                          now.map((one) => (one.conversationId === id ? { ...one, instructions } : one))
                        )
                      }}
                    />
                    <p className="text-caption">Mudar aqui muda só a equipe. O agente fica como está.</p>
                  </>
                )}
              </li>
            )
          })}
        </ul>
        {left > 0 && (
          <p className="text-caption" role="status">
            {left === 1 ? 'Falta 1 agente para você ler.' : `Faltam ${left} agentes para você ler.`}
          </p>
        )}
      </div>
    </Modal>
  )
}

export function UseTeam({ projectId, onClose }: { projectId: string; onClose(): void }) {
  const [teams, setTeams] = useState<Team[] | null>(null)
  const [team, setTeam] = useState<Team | null>(null)
  const [members, setMembers] = useState<TeamPlanMember[]>([])
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [removing, setRemoving] = useState<string | null>(null)
  const [progress, setProgress] = useState<{ at: number; total: number } | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    window.api.teams.list().then(setTeams, (err) => {
      setTeams([])
      setError(messageOf(err))
    })
  }, [])

  // O número de um nome repetido depende de quem está marcado.
  useEffect(() => {
    if (!team || progress) return
    let current = true
    window.api.teams.plan(projectId, team.id, [...picked]).then(
      (plan) => current && setMembers(plan),
      (err) => current && setError(messageOf(err))
    )
    return () => {
      current = false
    }
  }, [team, picked, projectId, progress])

  const choose = (next: Team): void => {
    setPicked(new Set(next.members.map((_, index) => index)))
    setTeam(next)
  }

  const remove = async (id: string): Promise<void> => {
    setRemoving(null)
    try {
      await window.api.teams.remove(id)
      setTeams(await window.api.teams.list())
    } catch (err) {
      setError(messageOf(err))
    }
  }

  const create = async (): Promise<void> => {
    if (!team) return
    const order = [...picked].sort((a, b) => a - b)
    const failed: { index: number; name: string }[] = []
    setError(null)
    for (const [at, index] of order.entries()) {
      setProgress({ at: at + 1, total: order.length })
      await window.api.teams
        .create(projectId, team.id, index)
        .catch(() => failed.push({ index, name: team.members[index].name }))
    }
    setProgress(null)
    if (failed.length === 0) return onClose()
    setPicked(new Set(failed.map((f) => f.index)))
    setError(
      failed.map((f) => `Não deu para criar ${f.name}.`).join(' ') +
        (failed.length < order.length ? ' Os outros foram criados.' : '')
    )
  }

  const count = picked.size
  return (
    <Modal
      title={team ? `Criar equipe "${team.name}"` : 'Criar equipe'}
      onClose={() => !progress && onClose()}
      footer={
        <>
          {progress && (
            <span className="studio__leaving" role="status">
              Criando {progress.at} de {progress.total}…
            </span>
          )}
          <Button disabled={!!progress} onClick={onClose}>
            Cancelar
          </Button>
          {team && (
            <Button
              variant="accent"
              disabled={count === 0 || !!progress}
              onClick={() => void create()}
            >
              Criar {count} {count === 1 ? 'agente' : 'agentes'}
            </Button>
          )}
        </>
      }
    >
      <div className="team">
        <Problem text={error} />
        {!team && teams?.length === 0 && (
          <p>Nenhuma equipe salva. Abra um projeto com agentes e salve a equipe dele.</p>
        )}
        {!team && (
          <ul className="team__list">
            {teams?.map((one) => (
              <li key={one.id} className="team__member">
                <div className="team__row">
                  <button type="button" className="popover__item" onClick={() => choose(one)}>
                    <span className="card__body">
                      <span className="popover__item-name">{one.name}</span>
                      <span className="text-caption">{one.members.map((m) => m.name).join(', ')}</span>
                    </span>
                  </button>
                  <IconButton
                    icon="delete"
                    label={`Apagar a equipe ${one.name}`}
                    danger
                    onClick={() => setRemoving(one.id)}
                  />
                </div>
                {removing === one.id && (
                  <div className="skill-card__confirm">
                    <span className="text-caption">
                      Apagar a equipe "{one.name}"? Os agentes já criados continuam.
                    </span>
                    <Button variant="accent" onClick={() => void remove(one.id)}>
                      Apagar
                    </Button>
                    <Button onClick={() => setRemoving(null)}>Cancelar</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {team && (
          <>
            <p className="text-caption">
              Eles entram parados. {LEFT_OUT} Você liga depois, em cada um, se quiser.
            </p>
            <ul className="team__list">
              {members.map((m, index) => (
                <li key={index} className="team__member">
                  <div className="team__row">
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={picked.has(index)}
                        disabled={!!progress}
                        onChange={() => setPicked((now) => toggled(now, index))}
                      />
                      <span className={`dot dot--${m.agent}`} />
                      {m.name}
                    </label>
                    <span className="text-caption">
                      {[agentName(m.agent), m.model, m.effort, ...m.skills].filter(Boolean).join(' · ')}
                    </span>
                  </div>
                  {picked.has(index) && m.newName !== m.name && (
                    <p className="text-caption">
                      Já existe {m.name} aqui. O novo será "{m.newName}".
                    </p>
                  )}
                  {m.modelGone && (
                    <p className="text-caption">
                      O modelo de {m.name} não existe mais. Vai usar o padrão.
                    </p>
                  )}
                  {m.missingSkills.map((skill, at) => (
                    <p key={at} className="text-caption">
                      A skill "{skill}" não existe neste projeto e ficou de fora.
                    </p>
                  ))}
                  <p className="team__instructions">{m.instructions.trim() || 'Sem instruções.'}</p>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Modal>
  )
}
