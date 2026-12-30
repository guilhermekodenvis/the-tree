// Painel "Regras da coluna": o que acontece quando um card entra nela. Liga uma
// automação do projeto e diz para onde o card vai quando ela termina. Grava a cada
// mudança, sem botão de salvar.
import { useEffect, useState } from 'react'
import type { AutomationSummary } from '../../../../shared/automation'
import type { Board, BoardColumn, ColumnRules } from '../../../../shared/board'
import { powerKey } from '../../../../shared/integrity'
import type { Conversation } from '../../../../shared/types'
import type { BoardState } from '../../hooks/useBoard'
import { messageOf } from '../../lib/errors'
import { OffNote } from '../OffNote'
import { IconButton } from '../ui/Button'
import { Icon } from '../ui/Icon'

const NONE: ColumnRules = { onEnter: null, onSuccess: null, onFailure: null }

export function RulesPanel({
  projectId,
  board,
  column,
  state,
  onClose
}: {
  projectId: string
  board: Board
  column: BoardColumn
  state: BoardState
  onClose(): void
}) {
  const [automations, setAutomations] = useState<AutomationSummary[] | null>(null)
  const [agents, setAgents] = useState<Conversation[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const rules = column.rules ?? NONE

  useEffect(() => {
    const failed = (err: unknown): void => setError(messageOf(err))
    window.api.automations.list(projectId).then(setAutomations, failed)
    window.api.conversations.list(projectId).then(setAgents, failed)
  }, [projectId])

  const set = (change: Partial<ColumnRules>): void => {
    void state.setRules(column.id, { ...rules, ...change })
  }
  // A automação escolhida foi excluída depois: a regra fica, mas não dispara.
  const removed =
    !!rules.onEnter && !!automations && !automations.some((a) => a.automation.id === rules.onEnter)
  const agentGone = !!rules.agent && !!agents && !agents.some((a) => a.id === rules.agent)
  const others = board.columns.filter((c) => c.id !== column.id)

  /** Lista de colunas de destino, avisando se a escolhida foi excluída. */
  const targetSelect = (
    value: string | null,
    onChange: (id: string | null) => void,
    label: string
  ) => (
    <select
      className="field"
      aria-label={label}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value || null)}
    >
      <option value="">Deixar onde está</option>
      {value && !board.columns.some((c) => c.id === value) && (
        <option value={value} disabled>
          Coluna excluída
        </option>
      )}
      {others.map((c) => (
        <option key={c.id} value={c.id}>
          Mover para "{c.name}"
        </option>
      ))}
    </select>
  )

  return (
    <aside className="step-panel" aria-label={`Regras da coluna ${column.name}`}>
      <header className="step-panel__header">
        <span className="step-panel__icon">
          <Icon name="flag" />
        </span>
        <span className="step-panel__kind truncate">Regras de "{column.name}"</span>
        <IconButton icon="dismiss" label="Fechar" onClick={onClose} />
      </header>
      <div className="step-panel__body">
        <OffNote keys={[powerKey.rule(projectId, column.id)]} />
        {error && (
          <p className="notice" role="alert">
            {error}
          </p>
        )}
        <label className="form-field">
          <span className="form-field__label">Quando um card entrar nesta coluna</span>
          <select
            className="field"
            value={
              rules.agent ? `agent:${rules.agent}` : rules.onEnter ? `run:${rules.onEnter}` : ''
            }
            onChange={(e) => {
              const [kind, id] = e.target.value.split(/:(.*)/)
              set({ onEnter: kind === 'run' ? id : null, agent: kind === 'agent' ? id : null })
            }}
          >
            <option value="">Nada</option>
            {removed && (
              <option value={`run:${rules.onEnter}`} disabled>
                Automação removida
              </option>
            )}
            {agentGone && (
              <option value={`agent:${rules.agent}`} disabled>
                Agente excluído
              </option>
            )}
            {automations && automations.length > 0 && (
              <optgroup label="Rodar a automação">
                {automations.map((a) => (
                  <option key={a.automation.id} value={`run:${a.automation.id}`}>
                    Rodar a automação "{a.automation.name}"
                  </option>
                ))}
              </optgroup>
            )}
            {agents && agents.length > 0 && (
              <optgroup label="Entregar a um agente">
                {agents.map((a) => (
                  <option key={a.id} value={`agent:${a.id}`}>
                    Entregar a {a.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <span className="form-field__hint">
            {agentGone
              ? 'O agente desta regra não existe mais. Escolha outro.'
              : rules.agent
                ? 'O agente recebe o título e a descrição do card.'
                : removed
                  ? 'A automação desta regra foi removida: ela não dispara. Escolha outra ou "Nada".'
                  : 'Vale quando o card é criado aqui ou chega de outra coluna (por você, por uma automação ou por um agente). Mudar a ordem dentro da coluna não dispara.'}
          </span>
        </label>

        {automations?.length === 0 && (
          <p className="step-panel__note">
            Este projeto ainda não tem automações. Crie uma na aba Automações.
          </p>
        )}

        {!rules.agent && (
          <>
            <label className="form-field">
              <span className="form-field__label">Quando a automação terminar bem</span>
              {targetSelect(rules.onSuccess, (onSuccess) => set({ onSuccess }), 'Ao terminar bem')}
            </label>

            <label className="form-field">
              <span className="form-field__label">
                Quando a automação falhar, for recusada, expirar ou for cancelada
              </span>
              {targetSelect(rules.onFailure, (onFailure) => set({ onFailure }), 'Ao falhar')}
            </label>

            <p className="step-panel__note">
              O card só muda de coluna se ainda estiver aqui quando a automação terminar. Para
              evitar idas e voltas sem fim, um card para depois de 10 movimentos automáticos
              seguidos, até você mesmo movê-lo. Vale para os próximos cards que entrarem.
            </p>
          </>
        )}
        {rules.agent && (
          <p className="step-panel__note">
            Movido por um agente, o card só é entregue depois do seu sim (menos o do CEO). Movido
            por uma automação, não é entregue.
          </p>
        )}
      </div>
    </aside>
  )
}
