// Painel "Regras da coluna": o que acontece quando um card entra nela. Liga uma
// automação do projeto e diz para onde o card vai quando ela termina. Grava a cada
// mudança, sem botão de salvar.
import { useEffect, useState } from 'react'
import type { AutomationSummary } from '../../../../shared/automation'
import type { Board, BoardColumn, ColumnRules } from '../../../../shared/board'
import type { BoardState } from '../../hooks/useBoard'
import { messageOf } from '../../lib/errors'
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
  const [error, setError] = useState<string | null>(null)
  const rules = column.rules ?? NONE

  useEffect(() => {
    window.api.automations.list(projectId).then(setAutomations, (err) => setError(messageOf(err)))
  }, [projectId])

  const set = (change: Partial<ColumnRules>): void => {
    void state.setRules(column.id, { ...rules, ...change })
  }
  // A automação escolhida foi excluída depois: a regra fica, mas não dispara.
  const removed =
    !!rules.onEnter && !!automations && !automations.some((a) => a.automation.id === rules.onEnter)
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
        {error && (
          <p className="notice" role="alert">
            {error}
          </p>
        )}
        <label className="form-field">
          <span className="form-field__label">Quando um card entrar nesta coluna</span>
          <select
            className="field"
            value={rules.onEnter ?? ''}
            onChange={(e) => set({ onEnter: e.target.value || null })}
          >
            <option value="">Nada</option>
            {removed && (
              <option value={rules.onEnter ?? ''} disabled>
                Automação removida
              </option>
            )}
            {(automations ?? []).map((a) => (
              <option key={a.automation.id} value={a.automation.id}>
                Rodar a automação "{a.automation.name}"
              </option>
            ))}
          </select>
          <span className="form-field__hint">
            {removed
              ? 'A automação desta regra foi removida: ela não dispara. Escolha outra ou "Nada".'
              : 'Vale quando o card é criado aqui ou chega de outra coluna (por você, por uma automação ou por um agente). Mudar a ordem dentro da coluna não dispara.'}
          </span>
        </label>

        {automations?.length === 0 && (
          <p className="step-panel__note">
            Este projeto ainda não tem automações. Crie uma na aba Automações.
          </p>
        )}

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
          O card só muda de coluna se ainda estiver aqui quando a automação terminar. Para evitar
          idas e voltas sem fim, um card para depois de 10 movimentos automáticos seguidos, até você
          mesmo movê-lo. Vale para os próximos cards que entrarem.
        </p>
      </div>
    </aside>
  )
}
