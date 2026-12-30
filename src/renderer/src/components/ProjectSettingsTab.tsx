// Aba "Configurações" do projeto: nome, pasta e grupo; modelo e esforço das
// conversas novas; quais ferramentas os agentes podem usar aqui; e remover o projeto.
// Tudo é gravado na hora, sem botão de salvar.
import { useEffect, useState, type ReactNode } from 'react'
import { AGENTS, menuModels, resolveSettings } from '../../../shared/agents'
import type { McpServerInfo } from '../../../shared/mcp'
import type {
  AgentId,
  Project,
  ProjectGroup,
  ProjectSettings,
  ProjectToolKey,
  ToolConnectorStatus,
  WebBrowserInfo
} from '../../../shared/types'
import { useProjectSettings } from '../hooks/useProjectSettings'
import { messageOf } from '../lib/errors'
import { powerKey } from '../../../shared/integrity'
import { OffNote } from './OffNote'
import { Button, IconButton } from './ui/Button'

/** Agentes com modelo e esforço para escolher. */
const CONFIGURABLE = AGENTS.filter((agent) => agent.models.length > 0)

/** Uma ferramenta na lista do bloco "Ferramentas". */
export interface ToolOption {
  key: ProjectToolKey
  name: string
  description: string
  /** Ligada no app (Conectores). Desligada, o projeto não tem como liberar. */
  connected: boolean
}

interface Props {
  project: Project
  groups: ProjectGroup[]
  onRename(name: string): Promise<void>
  onMove(groupId: string | null): Promise<void>
  /** Remove o projeto da lista (e apaga as conversas dele). */
  onRemove(): Promise<void>
}

export function ProjectSettingsTab({ project, groups, onRename, onMove, onRemove }: Props) {
  const { settings, error, update } = useProjectSettings(project.id)
  const [tools, setTools] = useState<ToolOption[] | null>(null)
  const [toolsError, setToolsError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    loadToolOptions()
      .then((list) => alive && setTools(list))
      .catch((err) => alive && setToolsError(messageOf(err)))
    return () => {
      alive = false
    }
  }, [])

  return (
    <div className="settings-tab">
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}

      <Section title="Geral">
        <GeneralBlock project={project} groups={groups} onRename={onRename} onMove={onMove} />
      </Section>

      <Section
        title="Conversas novas"
        caption="O modelo e o esforço com que as conversas novas deste projeto começam. As conversas que já existem não mudam."
      >
        {settings === null ? (
          <p className="text-caption">Carregando…</p>
        ) : (
          <div className="settings-defaults">
            {CONFIGURABLE.map((agent) => (
              <AgentDefaults
                key={agent.id}
                agent={agent.id}
                settings={settings}
                onChange={(change) =>
                  update((current) => ({
                    ...current,
                    defaults: {
                      ...current.defaults,
                      [agent.id]: { ...resolveSettings(agent.id, current.defaults[agent.id]), ...change }
                    }
                  }))
                }
              />
            ))}
          </div>
        )}
      </Section>

      <Section
        title="Ferramentas"
        caption="O que os agentes deste projeto podem usar. Vale para as próximas conversas e automações."
      >
        <OffNote keys={[powerKey.tools(project.id)]} />
        {toolsError && (
          <p className="notice" role="alert">
            {toolsError}
          </p>
        )}
        {settings === null || tools === null ? (
          !toolsError && <p className="text-caption">Carregando…</p>
        ) : (
          <ul className="settings-list">
            {tools.map((tool) => {
              const allowed = tool.connected && settings.tools[tool.key] !== false
              return (
                <li key={tool.key} className="settings-row">
                  <div className="card__body">
                    <span className="settings-row__name">{tool.name}</span>
                    <span className="text-caption">
                      {tool.connected ? tool.description : 'Desligado no app. Ligue em Conectores.'}
                    </span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={allowed}
                    aria-label={`${tool.name} neste projeto`}
                    className="switch switch--accent"
                    disabled={!tool.connected}
                    onClick={() =>
                      update((current) => ({
                        ...current,
                        tools: { ...current.tools, [tool.key]: !allowed }
                      }))
                    }
                  >
                    {allowed ? 'Liberado' : 'Bloqueado'}
                    <span className="switch__track">
                      <span className="switch__thumb" />
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        {settings !== null && (
          <LocalPorts
            ports={settings.localPorts}
            onChange={(localPorts) => update((current) => ({ ...current, localPorts }))}
          />
        )}
      </Section>

      <Section title="Remover projeto">
        <RemoveBlock project={project} onRemove={onRemove} />
      </Section>
    </div>
  )
}

/** Conectores de ferramenta do app e os MCPs cadastrados (um MCP cadastrado está ligado). */
async function loadToolOptions(): Promise<ToolOption[]> {
  const [statuses, browser, mcps]: [
    ToolConnectorStatus[],
    WebBrowserInfo,
    McpServerInfo[]
  ] = await Promise.all([
    window.api.connectors.tools(),
    window.api.webBrowser.info(),
    window.api.mcp.list()
  ])
  return [
    {
      key: 'maps',
      name: 'Google Maps',
      description: 'Pesquisar negócios e lugares.',
      connected: statuses.some((status) => status.id === 'maps' && status.connected)
    },
    {
      key: 'web-public',
      name: 'Navegador',
      description: 'Abrir sites sem as suas contas.',
      connected: browser.modes.public
    },
    {
      key: 'web',
      name: 'Usar as suas contas',
      description: 'Pede a você, site por site.',
      connected: browser.modes.accounts
    },
    // As abas do próprio projeto: não há o que ligar em Conectores.
    {
      key: 'board',
      name: 'Atividades',
      description: 'Ver o quadro deste projeto, criar, editar e mover cards.',
      connected: true
    },
    {
      key: 'agents',
      name: 'Agentes',
      description:
        'Ver, criar, ajustar e apagar as conversas da aba Agentes. Em conversas que já existem, o bypass só você liga.',
      connected: true
    },
    {
      key: 'agents-talk',
      name: 'Conversa entre agentes',
      description:
        'Ler o resumo e as mensagens de outros agentes e enviar prompts. Só o CEO envia sem pedir.',
      connected: true
    },
    {
      key: 'agents-bypass',
      name: 'Criar agente com bypass',
      description: 'Criar agentes que agem sem pedir autorização. Só o CEO cria sem pedir.',
      connected: true
    },
    {
      key: 'automations',
      name: 'Automações',
      description: 'Ver, criar, editar, rodar e apagar as automações deste projeto.',
      connected: true
    },
    {
      key: 'skills',
      name: 'Skills',
      description: 'Criar skills do projeto, trazer globais e tirar skills da aba Skills.',
      connected: true
    },
    {
      key: 'settings',
      name: 'Configurações',
      description:
        'Mudar o nome, o grupo e os padrões das conversas novas, e bloquear ferramentas (menos esta). Liberar, só você.',
      connected: true
    },
    ...mcps.map(
      (mcp): ToolOption => ({
        key: `mcp:${mcp.id}`,
        name: mcp.title,
        description: mcp.kind === 'local' ? 'MCP local.' : 'MCP remoto.',
        connected: true
      })
    )
  ]
}

function Section({
  title,
  caption,
  children
}: {
  title: string
  caption?: string
  children: ReactNode
}) {
  return (
    <section className="settings-section" aria-label={title}>
      <div>
        <h2 className="settings-section__title">{title}</h2>
        {caption && <p className="text-caption">{caption}</p>}
      </div>
      <div className="settings-section__body">{children}</div>
    </section>
  )
}

function GeneralBlock({
  project,
  groups,
  onRename,
  onMove
}: {
  project: Project
  groups: ProjectGroup[]
  onRename(name: string): Promise<void>
  onMove(groupId: string | null): Promise<void>
}) {
  const [name, setName] = useState(project.name)
  const [error, setError] = useState<string | null>(null)

  // O nome pode mudar por fora (tela de projetos); o campo acompanha.
  useEffect(() => setName(project.name), [project.name])

  const saveName = (): void => {
    const clean = name.trim()
    if (!clean) {
      setName(project.name)
      return
    }
    if (clean !== project.name) void onRename(clean)
  }

  const openFolder = async (): Promise<void> => {
    setError(null)
    try {
      await window.api.projects.openFolder(project.id)
    } catch (err) {
      setError(messageOf(err))
    }
  }

  return (
    <div className="form-grid">
      <label className="form-field">
        <span className="form-field__label">Nome do projeto</span>
        <input
          className="field"
          value={name}
          maxLength={80}
          onChange={(event) => setName(event.target.value)}
          onBlur={saveName}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
            if (event.key === 'Escape') {
              setName(project.name)
              event.currentTarget.blur()
            }
          }}
        />
        <span className="form-field__hint">Só o nome no app; a pasta não muda.</span>
      </label>
      <label className="form-field">
        <span className="form-field__label">Grupo</span>
        <select
          className="field"
          value={project.groupId ?? ''}
          onChange={(event) => void onMove(event.target.value || null)}
        >
          {groups.map((group) => (
            <option key={group.id} value={group.id}>
              {group.name}
            </option>
          ))}
          <option value="">Sem grupo</option>
        </select>
      </label>
      <div className="form-field settings-folder">
        <span className="form-field__label">Pasta</span>
        <div className="settings-folder__row">
          <span className="text-caption text-mono truncate" title={project.path}>
            {project.path}
          </span>
          <Button icon="folder" onClick={() => void openFolder()}>
            Abrir pasta
          </Button>
        </div>
        {error && (
          <p className="notice" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  )
}

function AgentDefaults({
  agent,
  settings,
  onChange
}: {
  agent: AgentId
  settings: ProjectSettings
  onChange(change: { model?: string; effort?: string }): void
}) {
  const info = AGENTS.find((a) => a.id === agent)
  if (!info) return null
  const current = resolveSettings(agent, settings.defaults[agent])
  return (
    <div className="settings-agent">
      <span className="settings-row__name">
        <span className={`dot dot--${agent}`} /> {info.name}
      </span>
      <div className="form-row">
        <label className="form-field">
          <span className="form-field__label">Modelo</span>
          <select
            className="field"
            value={current.model ?? ''}
            onChange={(event) => onChange({ model: event.target.value })}
          >
            {menuModels(agent, current.model).map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.label}
              </option>
            ))}
          </select>
        </label>
        <label className="form-field">
          <span className="form-field__label">Esforço</span>
          <select
            className="field"
            value={current.effort ?? ''}
            onChange={(event) => onChange({ effort: event.target.value })}
          >
            {info.efforts.map((choice) => (
              <option key={choice.id} value={choice.id}>
                {choice.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  )
}

/** Portas de localhost liberadas para o navegador sem as contas. Só o dono muda. */
function LocalPorts({ ports, onChange }: { ports: number[]; onChange(ports: number[]): void }) {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)

  const add = (): void => {
    const port = Number(text)
    if (!/^\d+$/.test(text.trim()) || port < 1 || port > 65535) {
      setError('Use um número de 1 a 65535.')
      return
    }
    if (ports.length >= 10) {
      setError('No máximo 10 portas.')
      return
    }
    setError(null)
    setText('')
    if (!ports.includes(port)) onChange([...ports, port])
  }

  return (
    <div className="form-field">
      <span className="form-field__label">Sites em teste neste computador</span>
      <span className="form-field__hint">
        Para os agentes abrirem o site que você está desenvolvendo. Sempre sem as suas contas.
      </span>
      {ports.map((port) => (
        <div key={port} className="web-sites__row">
          <span>localhost:{port}</span>
          <IconButton
            icon="dismiss"
            label={`Retirar localhost:${port}`}
            onClick={() => onChange(ports.filter((p) => p !== port))}
          />
        </div>
      ))}
      <form
        className="web-sites__row web-sites__row--port"
        onSubmit={(event) => {
          event.preventDefault()
          add()
        }}
      >
        <span>localhost:</span>
        <input
          className="field"
          value={text}
          inputMode="numeric"
          placeholder="3000"
          aria-label="Porta"
          onChange={(event) => setText(event.target.value)}
        />
        <Button type="submit">Liberar</Button>
      </form>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

function RemoveBlock({ project, onRemove }: { project: Project; onRemove(): Promise<void> }) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)

  if (!confirming) {
    return (
      <div className="settings-row">
        <span className="text-caption">
          Tira o projeto do The Tree e apaga as conversas dele. A pasta no disco não é alterada.
        </span>
        <Button onClick={() => setConfirming(true)}>Remover projeto</Button>
      </div>
    )
  }
  return (
    <div className="settings-confirm">
      <p className="settings-row__name">Remover {project.name}?</p>
      <p className="text-caption">
        As conversas deste projeto serão apagadas. A pasta no disco não é alterada.
      </p>
      <div className="key-form__actions">
        <Button
          variant="accent"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void onRemove().finally(() => setBusy(false))
          }}
        >
          Remover
        </Button>
        <Button onClick={() => setConfirming(false)}>Cancelar</Button>
      </div>
    </div>
  )
}
