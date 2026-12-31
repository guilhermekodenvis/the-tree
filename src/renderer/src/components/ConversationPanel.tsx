// Painel ao lado da conversa, com duas abas:
// - "Resumo em tempo real": a IA reescreve o resumo depois de cada resposta (agregando,
//   não começando do zero) e a tela o desenha como um painel de blocos (summary/). Um
//   clique edita; a próxima atualização mantém as suas mudanças.
//   Nos projetos, "Projeto" mostra ali mesmo o resumo do CEO, que é o geral de tudo.
// - "Configurações": ajustes fixos da conversa (skills que valem em toda a conversa,
//   instruções fixas, resumo automático) e, nos projetos, a marca de CEO.
import { useEffect, useRef, useState } from 'react'
import { SITE_LEVELS, type WebSite } from '../../../shared/automation'
import { powerKey } from '../../../shared/integrity'
import type { Conversation, ConversationPreset, Skill } from '../../../shared/types'
import { NewsLine } from './NewsList'
import { OffNote } from './OffNote'
import { SummaryTab } from './summary/SummaryTab'
import { Button, IconButton } from './ui/Button'
import { ResizeHandle, useSize } from './ui/ResizeHandle'
import { Tabs } from './ui/Tabs'

/** Largura do painel, em % do espaço da conversa: acompanha o tamanho da janela. */
const WIDTH_KEY = 'the-tree:chat-panel-width'

type Tab = 'summary' | 'settings'
/** De quem é o resumo à vista: o desta conversa ou o do CEO. */
type View = 'own' | 'project'

/** Marca de CEO do projeto, como a aba Configurações precisa. */
export interface CeoChoice {
  on: boolean
  /** Outro agente que é o CEO agora; null = ninguém (ou este mesmo). */
  current: Conversation | null
  onChange(on: boolean): void
}

interface Props {
  projectId: string
  conversationId: string
  preset: ConversationPreset
  onPresetChange(change: Partial<ConversationPreset>): void
  /** Continuar sozinho quando o limite de uso renovar (S22). */
  continueOnLimit: boolean
  onContinueOnLimit(on: boolean): void
  /** Ausente nos chats rápidos: não têm CEO. */
  ceo?: CeoChoice
  /** Nome da conversa. */
  title: string
  /** Skills que a conversa pode usar (as mesmas do menu "/"). */
  loadSkills(): Promise<Skill[]>
  /** O resumo (e a linha do tempo, que fica nele) entrou ou saiu da vista. */
  onSummaryShown(shown: boolean): void
  onClose(): void
}

export function ConversationPanel(props: Props) {
  const [tab, setTab] = useState<Tab>('summary')
  const [view, setView] = useState<View>('own')
  const { onSummaryShown, ceo } = props
  const ref = useRef<HTMLElement>(null)
  const width = useSize(WIDTH_KEY)
  // Na conversa do próprio CEO os dois seriam o mesmo; chats rápidos não têm CEO.
  const choice = ceo !== undefined && !ceo.on
  const own = !choice || view === 'own'
  useEffect(() => {
    onSummaryShown(tab === 'summary' && own)
    return () => onSummaryShown(false)
  }, [tab, own, onSummaryShown])
  return (
    <aside
      ref={ref}
      className="conv-panel"
      aria-label="Painel da conversa"
      style={width === null ? undefined : { flexBasis: `${width}%` }}
    >
      <ResizeHandle
        storageKey={WIDTH_KEY}
        label="Largura do painel"
        target={ref}
        edge="left"
        relative
      />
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
          <>
            {ceo?.on && (
              <NewsLine projectId={props.projectId} conversationId={props.conversationId} />
            )}
            {choice && (
              <Tabs<View>
                label="Resumo de quem"
                active={view}
                onChange={setView}
                tabs={[
                  { id: 'own', label: 'Esta conversa' },
                  { id: 'project', label: 'Projeto' }
                ]}
              />
            )}
            {own ? (
              <SummaryTab
                key={props.conversationId}
                projectId={props.projectId}
                conversationId={props.conversationId}
                title={props.title}
                auto={props.preset.autoSummary}
              />
            ) : (
              <ProjectSummary projectId={props.projectId} ceo={ceo?.current ?? null} />
            )}
          </>
        ) : (
          <SettingsTab {...props} />
        )}
      </div>
    </aside>
  )
}

/** O geral do projeto: o resumo do CEO, com o mesmo painel. O que muda aqui muda lá. */
function ProjectSummary({ projectId, ceo }: { projectId: string; ceo: Conversation | null }) {
  if (!ceo) {
    return (
      <p className="step-panel__note">
        Este projeto ainda não tem um CEO. Abra a conversa dele e ligue &quot;CEO deste
        projeto&quot; em Configurações.
      </p>
    )
  }
  return (
    <SummaryTab
      key={ceo.id}
      projectId={projectId}
      conversationId={ceo.id}
      title={ceo.name}
      auto={ceo.preset.autoSummary}
      ofCeo
    />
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
            Hoje o CEO é {ceo.current?.name}. Passar para {title}?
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

/** Sites que o dono liberou nesta conversa com as contas dele (regra S18). */
function SitesSection({ conversationId }: { conversationId: string }) {
  const [sites, setSites] = useState<WebSite[]>([])
  useEffect(() => {
    let alive = true
    const load = (): void =>
      void window.api.webBrowser
        .sites(conversationId)
        .then((list) => alive && setSites(list))
        .catch(() => undefined)
    load()
    const off = window.api.webBrowser.onSites(load)
    return () => {
      alive = false
      off()
    }
  }, [conversationId])
  return (
    <section className="conv-settings__section">
      <h3 className="settings-section__title">Sites com a sua conta</h3>
      {sites.length === 0 ? (
        <p className="text-caption">Nenhum site liberado nesta conversa.</p>
      ) : (
        <ul className="web-sites__list">
          {sites.map((site) => (
            <li key={site.host} className="web-sites__row">
              <span>{site.host}</span>
              <span className="text-caption">{SITE_LEVELS[site.level]}</span>
              <Button
                aria-label={`Retirar ${site.host}`}
                onClick={() =>
                  void window.api.webBrowser.removeSite(conversationId, site.host).then(setSites)
                }
              >
                Retirar
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function SettingsTab({
  projectId,
  conversationId,
  preset,
  onPresetChange,
  continueOnLimit,
  onContinueOnLimit,
  loadSkills,
  ceo,
  title
}: Props) {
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
      <OffNote keys={[powerKey.ceo(projectId, conversationId)]} />
      {ceo && <CeoSection ceo={ceo} title={title} />}
      <section className="conv-settings__section">
        <h3 className="settings-section__title">Skills fixas</h3>
        <OffNote keys={[powerKey.skills(projectId, conversationId)]} />
        <p className="text-caption">
          Valem em toda a conversa, sem precisar escolher com &quot;/&quot;. Vão no começo e de novo
          sempre que mudarem. O The Tree confere quais são e onde ficam, não o texto: se o arquivo mudar,
          o agente recebe o texto novo.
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
        <OffNote keys={[powerKey.instructions(projectId, conversationId)]} />
        <p className="text-caption">
          Texto que vale em toda a conversa (ex.: &quot;responda em tópicos curtos&quot;). Vai no
          começo e de novo sempre que mudar.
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

      <section className="conv-settings__section">
        <div className="settings-row">
          <div className="card__body">
            <span className="settings-row__name">Continuar quando o limite renovar</span>
            <span className="text-caption">
              Se o limite acabar no meio de uma resposta, o The Tree pede para continuar na hora
              certa. No máximo 2 vezes por mensagem sua.
            </span>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={continueOnLimit}
            aria-label="Continuar quando o limite renovar"
            className="switch switch--accent"
            onClick={() => onContinueOnLimit(!continueOnLimit)}
          >
            {continueOnLimit ? 'Ligado' : 'Desligado'}
            <span className="switch__track">
              <span className="switch__thumb" />
            </span>
          </button>
        </div>
      </section>

      <SitesSection conversationId={conversationId} />

      <p className="step-panel__note">Vale a partir da próxima mensagem.</p>
    </div>
  )
}
