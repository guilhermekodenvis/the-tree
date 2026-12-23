// Painel ao lado da conversa, com duas abas:
// - "Resumo em tempo real": a IA reescreve o resumo depois de cada resposta (agregando,
//   não começando do zero). Você pode editar por cima; a próxima atualização mantém as
//   suas mudanças.
// - "Configurações": ajustes fixos da conversa (skills que vão em toda mensagem,
//   instruções fixas, resumo automático) e, nos projetos, a marca de CEO.
import { useEffect, useRef, useState } from 'react'
import type { ConversationPreset, ConversationSummary, Skill } from '../../../shared/types'
import { messageOf } from '../lib/errors'
import { Markdown } from './Markdown'
import { Button, IconButton } from './ui/Button'
import { Tabs } from './ui/Tabs'

type Tab = 'summary' | 'settings'

/** Marca de CEO do projeto, como a aba Configurações precisa. */
export interface CeoChoice {
  on: boolean
  /** Nome de outro agente que é o CEO agora; null = ninguém (ou este mesmo). */
  current: string | null
  onChange(on: boolean): void
}

interface Props {
  projectId: string
  conversationId: string
  preset: ConversationPreset
  onPresetChange(change: Partial<ConversationPreset>): void
  /** Ausente nos chats rápidos: não têm CEO. */
  ceo?: CeoChoice
  /** Nome da conversa. */
  title: string
  /** Skills que a conversa pode usar (as mesmas do menu "/"). */
  loadSkills(): Promise<Skill[]>
  onClose(): void
}

export function ConversationPanel(props: Props) {
  const [tab, setTab] = useState<Tab>('summary')
  return (
    <aside className="conv-panel" aria-label="Painel da conversa">
      <header className="conv-panel__header">
        <Tabs<Tab>
          label="Painel da conversa"
          active={tab}
          onChange={setTab}
          tabs={[
            { id: 'summary', label: 'Resumo em tempo real', icon: 'document' },
            { id: 'settings', label: 'Configurações', icon: 'settings' }
          ]}
        />
        <IconButton icon="dismiss" label="Fechar o painel" onClick={props.onClose} />
      </header>
      <div className="conv-panel__body">
        {tab === 'summary' ? (
          <SummaryTab
            key={props.conversationId}
            projectId={props.projectId}
            conversationId={props.conversationId}
            auto={props.preset.autoSummary}
          />
        ) : (
          <SettingsTab {...props} />
        )}
      </div>
    </aside>
  )
}

// ---- Resumo -----------------------------------------------------------------------------

function timeOf(ms: number): string {
  const d = new Date(ms)
  const today = new Date().toDateString() === d.toDateString()
  const time = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  return today ? `às ${time}` : `em ${d.toLocaleDateString('pt-BR')} às ${time}`
}

function SummaryTab({
  projectId,
  conversationId,
  auto
}: {
  projectId: string
  conversationId: string
  auto: boolean
}) {
  const [summary, setSummary] = useState<ConversationSummary | null>(null)
  const [draft, setDraft] = useState('')
  const [view, setView] = useState<'view' | 'edit'>('view')
  const [error, setError] = useState<string | null>(null)
  const timer = useRef<number | null>(null)
  // Há edição sua ainda não gravada: o texto da IA que chegar não passa por cima dela.
  const pending = useRef(false)

  useEffect(() => {
    let alive = true
    window.api.conversations.getSummary(projectId, conversationId).then(
      (loaded) => {
        if (!alive) return
        setSummary(loaded)
        setDraft(loaded.text)
      },
      (err) => alive && setError(messageOf(err))
    )
    const stop = window.api.conversations.onSummary((change) => {
      if (change.conversationId !== conversationId) return
      setSummary(change.summary)
      if (!pending.current) setDraft(change.summary.text)
    })
    return () => {
      alive = false
      stop()
    }
  }, [projectId, conversationId])

  const save = async (): Promise<void> => {
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = null
    if (!pending.current) return
    pending.current = false
    try {
      setSummary(await window.api.conversations.setSummary(projectId, conversationId, draft))
    } catch (err) {
      setError(messageOf(err))
    }
  }
  // Grava o que estiver pendente ao fechar o painel ou trocar de conversa.
  const latest = useRef(save)
  latest.current = save
  useEffect(() => () => void latest.current(), [])

  const refresh = async (): Promise<void> => {
    await save()
    setError(null)
    try {
      await window.api.conversations.refreshSummary(projectId, conversationId)
    } catch (err) {
      setError(messageOf(err))
    }
  }

  if (!summary) {
    return error ? (
      <p className="notice" role="alert">
        {error}
      </p>
    ) : (
      <p className="text-caption">Carregando…</p>
    )
  }

  const status = summary.updating
    ? 'Atualizando o resumo…'
    : summary.updatedAt
      ? `Atualizado ${timeOf(summary.updatedAt)}`
      : 'Ainda sem resumo'

  return (
    <div className="conv-summary">
      <div className="conv-summary__bar">
        <span
          className={`text-caption ${summary.updating ? 'conv-summary__busy' : ''}`}
          role="status"
        >
          {status}
        </span>
        <Tabs<'view' | 'edit'>
          label="Modo do resumo"
          active={view}
          onChange={(next) => {
            if (next === 'view') void save()
            setView(next)
          }}
          tabs={[
            { id: 'view', label: 'Ver' },
            { id: 'edit', label: 'Editar' }
          ]}
        />
        <Button icon="refresh" disabled={summary.updating} onClick={() => void refresh()}>
          Atualizar agora
        </Button>
      </div>

      {(error || summary.error) && (
        <p className="notice" role="alert">
          {error ?? summary.error}
        </p>
      )}

      {view === 'edit' ? (
        <textarea
          className="field conv-summary__editor text-mono"
          aria-label="Resumo da conversa"
          placeholder="Escreva aqui o que quiser manter no resumo (aceita Markdown)."
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value)
            pending.current = true
            if (timer.current) window.clearTimeout(timer.current)
            timer.current = window.setTimeout(() => void latest.current(), 800)
          }}
          onBlur={() => void save()}
        />
      ) : draft.trim() ? (
        <div className="conv-summary__view markdown">
          <Markdown text={draft} />
        </div>
      ) : (
        <p className="step-panel__note">
          O resumo aparece aqui depois da primeira resposta do agente: objetivo, o que está sendo
          construído, decisões, números e próximos passos.
        </p>
      )}

      <p className="step-panel__note">
        {auto
          ? 'Atualiza sozinho depois de cada resposta. Você pode editar: a próxima atualização mantém as suas mudanças.'
          : 'A atualização automática está desligada (aba Configurações). Use "Atualizar agora".'}
      </p>
    </div>
  )
}

// ---- Configurações -------------------------------------------------------------------

/** "CEO deste projeto". Já havendo outro, pede confirmação antes de trocar. */
function CeoSection({ ceo, title }: { ceo: CeoChoice; title: string }) {
  const [confirming, setConfirming] = useState(false)
  // O outro CEO deixou de ser (ou este já virou): não há mais o que confirmar.
  const asking = confirming && !ceo.on && ceo.current !== null
  return (
    <section className="conv-settings__section">
      <div className="settings-row">
        <div className="card__body">
          <span className="settings-row__name">CEO deste projeto</span>
          <span className="text-caption">
            Pode enviar prompts, criar agentes com bypass e mudar outros agentes sem pedir a sua
            autorização.
          </span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={ceo.on}
          aria-label="CEO deste projeto"
          className="switch switch--accent"
          onClick={() => {
            if (!ceo.on && ceo.current !== null) setConfirming(true)
            else ceo.onChange(!ceo.on)
          }}
        >
          {ceo.on ? 'Ligado' : 'Desligado'}
          <span className="switch__track">
            <span className="switch__thumb" />
          </span>
        </button>
      </div>
      {asking && (
        <div className="settings-confirm" role="alert">
          <p className="text-caption">
            Hoje o CEO é {ceo.current}. Passar para {title}?
          </p>
          <div className="key-form__actions">
            <Button
              variant="accent"
              onClick={() => {
                setConfirming(false)
                ceo.onChange(true)
              }}
            >
              Trocar
            </Button>
            <Button onClick={() => setConfirming(false)}>Cancelar</Button>
          </div>
        </div>
      )}
    </section>
  )
}

function SettingsTab({ preset, onPresetChange, loadSkills, ceo, title }: Props) {
  const [skills, setSkills] = useState<Skill[] | null>(null)
  const [instructions, setInstructions] = useState(preset.instructions)

  // Uma vez ao abrir a aba: quem chama passa uma função nova a cada desenho da conversa.
  useEffect(() => {
    loadSkills().then(setSkills, () => setSkills([]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => setInstructions(preset.instructions), [preset.instructions])

  const chosen = preset.skills.map(
    (id) => skills?.find((s) => s.id === id) ?? { id, name: 'Skill não encontrada', missing: true }
  )
  const addable = (skills ?? []).filter((s) => !preset.skills.includes(s.id) && !s.missing)

  return (
    <div className="conv-settings">
      {ceo && <CeoSection ceo={ceo} title={title} />}
      <section className="conv-settings__section">
        <h3 className="settings-section__title">Skills fixas</h3>
        <p className="text-caption">
          Vão junto de toda mensagem desta conversa, sem precisar escolher com &quot;/&quot;.
        </p>
        {chosen.length > 0 && (
          <ul className="conv-settings__skills">
            {chosen.map((skill) => (
              <li key={skill.id} className={`chip ${skill.missing ? 'chip--warning' : ''}`}>
                <span className="truncate">{skill.name}</span>
                <button
                  type="button"
                  className="chip__remove"
                  aria-label={`Tirar ${skill.name}`}
                  title="Tirar das skills fixas"
                  onClick={() =>
                    onPresetChange({ skills: preset.skills.filter((id) => id !== skill.id) })
                  }
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <select
          className="field"
          value=""
          aria-label="Adicionar skill fixa"
          disabled={skills === null || addable.length === 0}
          onChange={(event) => {
            if (event.target.value)
              onPresetChange({ skills: [...preset.skills, event.target.value] })
          }}
        >
          <option value="">
            {skills === null
              ? 'Carregando skills…'
              : addable.length === 0
                ? skills.length === 0
                  ? 'Nenhuma skill disponível (adicione em Skills)'
                  : 'Todas as skills já estão fixas'
                : 'Adicionar skill fixa…'}
          </option>
          {addable.map((skill) => (
            <option key={skill.id} value={skill.id}>
              {skill.name}
            </option>
          ))}
        </select>
      </section>

      <section className="conv-settings__section">
        <h3 className="settings-section__title">Instruções fixas</h3>
        <p className="text-caption">
          Texto que vai no fim de toda mensagem (ex.: &quot;responda em tópicos curtos&quot;).
        </p>
        <textarea
          className="field conv-settings__instructions"
          aria-label="Instruções fixas"
          maxLength={10000}
          placeholder="Nenhuma"
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
          onBlur={() => {
            if (instructions !== preset.instructions) onPresetChange({ instructions })
          }}
        />
      </section>

      <section className="conv-settings__section">
        <div className="settings-row">
          <div className="card__body">
            <span className="settings-row__name">Resumo em tempo real</span>
            <span className="text-caption">Atualizar sozinho depois de cada resposta.</span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={preset.autoSummary}
            className="switch switch--accent"
            onClick={() => onPresetChange({ autoSummary: !preset.autoSummary })}
          >
            {preset.autoSummary ? 'Ligado' : 'Desligado'}
            <span className="switch__track">
              <span className="switch__thumb" />
            </span>
          </button>
        </div>
      </section>

      <p className="step-panel__note">Vale a partir da próxima mensagem.</p>
    </div>
  )
}
