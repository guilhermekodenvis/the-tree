// Tela "Conectores" do menu lateral: serviços de fora que o The Tree e os agentes
// usam. (As contas do Claude e do ChatGPT ficam em "Modelos de IA".)
//
// - Gmail (e outros SMTP antigos): envio de e-mails nos passos das automações;
//   pode haver vários.
// - Google Maps: pesquisa de lugares (Places API) para os agentes; chave de API.
// - Navegador: os agentes abrem sites no Chrome, sem conta nenhuma; e, se você permitir,
//   com as contas em que você entrou num perfil só do The Tree (tools/web.ts).
// - Chamadas de fora: o endereço por onde outros sistemas rodam automações (webhook/).
//
// Google Maps e o Navegador viram ferramentas dos agentes (Claude e ChatGPT) em
// qualquer conversa, chat rápido ou automação que começar depois de ligar.
// (Os MCPs têm a tela própria "MCP", em McpScreen.tsx.)
import { useCallback, useEffect, useState } from 'react'
import { GMAIL_PRESET, type Connector, type ConnectorInput } from '../../../shared/automation'
import { powerKey } from '../../../shared/integrity'
import type { TunnelState } from '../../../shared/webhook'
import type { ToolConnectorId, ToolConnectorStatus, WebBrowserInfo } from '../../../shared/types'
import { messageOf } from '../lib/errors'
import { TunnelForm, tunnelDetail } from './connections/TunnelForm'
import { ConnectionsPage, type AddedItem, type NewItem } from './connections/ConnectionsPage'
import { Button } from './ui/Button'

const TOOLS: Record<ToolConnectorId, { name: string; description: string }> = {
  maps: {
    name: 'Google Maps',
    description:
      'Os agentes pesquisam negócios no Google Maps: nota, avaliações, telefone e site. Usa uma chave de API sua.'
  },
  web: {
    name: 'Navegador',
    description:
      'Abre sites sem as suas contas. Quando precisar delas, o agente pede.'
  }
}

const REMOVE_WARNING: Record<ToolConnectorId, string> = {
  maps: 'A chave será apagada deste computador e os agentes deixam de pesquisar no Google Maps.',
  web: 'Os agentes deixam de abrir sites e de usar as suas contas. Você continua logado no navegador do The Tree; para sair das contas, use "Sair de todas as contas" em Editar.'
}

export function ConnectorsScreen() {
  const [smtp, setSmtp] = useState<Connector[] | null>(null)
  const [tools, setTools] = useState<ToolConnectorStatus[] | null>(null)
  const [calls, setCalls] = useState<TunnelState | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    const [s, t, c] = await Promise.all([
      window.api.connectors.list(),
      window.api.connectors.tools(),
      window.api.webhook.tunnel()
    ])
    setSmtp(s)
    setTools(t)
    setCalls(c)
  }, [])

  useEffect(() => {
    refresh().catch((err) => setError(messageOf(err)))
  }, [refresh])

  // A janela das contas abre e fecha por fora: o cartão acompanha.
  useEffect(
    () => window.api.webBrowser.onChanged(() => void refresh().catch(() => undefined)),
    [refresh]
  )

  useEffect(
    () => window.api.webhook.onChanged(() => void refresh().catch(() => undefined)),
    [refresh]
  )

  const added: AddedItem[] = [
    ...(smtp ?? []).map((c): AddedItem => ({
      key: c.id,
      powerKey: powerKey.one('connector', c.id),
      logo: c.host === GMAIL_PRESET.host ? 'gmail' : 'smtp',
      name: c.name,
      detail: c.hasPassword ? c.user : `${c.user} · sem senha salva`,
      retype: c.addressChanged
        ? `O endereço de ${c.name} mudou. A senha não foi enviada ao endereço novo.`
        : undefined,
      view: `smtp:${c.id}`,
      removeWarning: 'Os passos de e-mail que usam este conector vão falhar.',
      remove: () => window.api.connectors.remove(c.id),
      actions: [
        {
          icon: 'send',
          label: 'Enviar e-mail de teste',
          disabled: !c.hasPassword,
          run: async () => {
            const to = await window.api.connectors.test(c.id)
            return `E-mail de teste enviado para ${to}. Confira a caixa de entrada.`
          }
        }
      ]
    })),
    ...(tools ?? [])
      .filter((t) => t.connected)
      .map((t): AddedItem => ({
        key: t.id,
        // Google Maps e Navegador são assinados juntos: moram no mesmo arquivo.
        powerKey: powerKey.one('connector', 'tools'),
        logo: t.id,
        name: TOOLS[t.id].name,
        detail: t.detail ?? 'Conectado',
        view: t.id,
        removeWarning: REMOVE_WARNING[t.id],
        remove: async () => {
          await window.api.connectors.disconnectTool(t.id)
        },
        actions: [
          ...(t.id === 'web'
            ? [
                {
                  icon: 'login' as const,
                  label: 'Abrir para entrar nas contas',
                  run: async () => {
                    await window.api.webBrowser.openLogin()
                    return 'O Chrome do The Tree abriu. Entre nas contas que quiser e feche a janela quando terminar.'
                  }
                }
              ]
            : []),
          { icon: 'play', label: 'Testar', run: () => window.api.connectors.testTool(t.id) }
        ]
      })),
    ...(calls?.address
      ? [
          {
            key: 'calls',
            powerKey: powerKey.one('webhook', 'tunnel'),
            logo: 'calls' as const,
            name: 'Chamadas de fora',
            detail: `${tunnelDetail(calls)} · ${calls.address}`,
            view: 'calls',
            removeWarning: 'O túnel fecha e nada de fora roda mais as suas automações.',
            remove: () => window.api.webhook.removeTunnel()
          }
        ]
      : [])
  ]

  const available: NewItem[] = [
    {
      key: 'gmail',
      logo: 'gmail',
      name: 'Gmail',
      description: 'Envia e-mails nos passos das automações. Pode conectar mais de uma conta.',
      view: 'smtp:new'
    },
    ...(tools ?? [])
      .filter((t) => !t.connected)
      .map((t): NewItem => ({ key: t.id, logo: t.id, ...TOOLS[t.id], view: t.id })),
    ...(calls && !calls.address
      ? [
          {
            key: 'calls',
            logo: 'calls' as const,
            name: 'Chamadas de fora',
            description: 'Um endereço seu para outros sistemas rodarem automações.',
            view: 'calls'
          }
        ]
      : [])
  ]

  return (
    <ConnectionsPage
      title="Conectores"
      caption="Serviços que o The Tree e os agentes usam: e-mail, Google Maps e navegador."
      addLabel="Adicionar conector"
      addedTab="Conectores adicionados"
      newTab="Novos conectores"
      emptyIcon="plug"
      emptyTitle="Nenhum conector ainda"
      emptyText="Conecte o Gmail, o Google Maps ou o navegador."
      nothingNew="Todos os conectores já estão ligados."
      loading={(smtp === null || tools === null) && !error}
      loadError={error}
      added={added}
      available={available}
      refresh={refresh}
      renderView={(view, context) => {
        if (view === 'maps') {
          return {
            title: context.editing ? 'Google Maps' : 'Conectar Google Maps',
            body: (
              <MapsForm editing={context.editing} onDone={context.done} onCancel={context.cancel} />
            )
          }
        }
        if (view === 'calls') {
          return {
            title: 'Chamadas de fora',
            body: <TunnelForm onDone={context.done} onCancel={context.cancel} />
          }
        }
        if (view === 'web') {
          return {
            title: context.editing ? 'Navegador' : 'Conectar Navegador',
            body: (
              <WebForm editing={context.editing} onDone={context.done} onCancel={context.cancel} />
            )
          }
        }
        const editing = (smtp ?? []).find((c) => `smtp:${c.id}` === view) ?? null
        return {
          title: editing ? `Editar ${editing.name}` : 'Conectar Gmail',
          body: (
            <SmtpForm editing={editing} onSaved={() => context.done()} onCancel={context.cancel} />
          )
        }
      }}
    />
  )
}

/** Chave da Places API. Ao salvar, faz uma pesquisa de teste. */
function MapsForm({
  editing,
  onDone,
  onCancel
}: {
  editing: boolean
  onDone(message?: string): void
  onCancel(): void
}) {
  const [key, setKey] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const save = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      await window.api.connectors.connectTool('maps', key)
      setKey('')
      onDone(await window.api.connectors.testTool('maps'))
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      className="key-form"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <p className="text-caption">Para criar a chave, no Google Cloud:</p>
      <ol className="text-caption steps-list">
        <li>
          Abra{' '}
          <a
            className="link"
            href="https://console.cloud.google.com/apis/library/places.googleapis.com"
            target="_blank"
            rel="noreferrer"
          >
            a página da Places API (New)
          </a>
          , escolha ou crie um projeto e clique em <strong>Ativar</strong>.
        </li>
        <li>Ative o faturamento do projeto (o Google dá um crédito mensal gratuito).</li>
        <li>
          Em{' '}
          <a
            className="link"
            href="https://console.cloud.google.com/apis/credentials"
            target="_blank"
            rel="noreferrer"
          >
            Credenciais
          </a>
          , clique em <strong>Criar credenciais → Chave de API</strong> e copie a chave.
        </li>
      </ol>
      <label className="key-form__label" htmlFor="maps-key">
        Chave de API do Google Maps
      </label>
      <input
        id="maps-key"
        className="field"
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder={editing ? 'Deixe em branco para manter a chave salva' : 'Cole aqui a chave'}
        value={key}
        onChange={(event) => setKey(event.target.value)}
      />
      <p className="text-caption">
        A chave fica criptografada neste computador. Cada pesquisa dos agentes é cobrada pelo Google
        na sua conta.
      </p>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      <div className="key-form__actions">
        <Button variant="accent" type="submit" disabled={saving || (!editing && !key.trim())}>
          {saving ? 'Testando…' : editing ? 'Salvar e testar' : 'Conectar e testar'}
        </Button>
        <Button onClick={onCancel}>Cancelar</Button>
      </div>
    </form>
  )
}

/**
 * Navegador: ligar, o que os agentes podem, a janela do Chrome para entrar nas contas, sites
 * permitidos e "Sair de todas as contas". A senha nunca passa por aqui: o dono entra
 * nas contas na própria janela do Chrome, e a tela só vê os nomes dos sites.
 */
function WebForm({
  editing,
  onDone,
  onCancel
}: {
  editing: boolean
  onDone(message?: string): void
  onCancel(): void
}) {
  const [info, setInfo] = useState<WebBrowserInfo | null>(null)
  const [sites, setSites] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    window.api.webBrowser
      .info()
      .then((value) => {
        setInfo(value)
        setSites(value.allowedSites.join('\n'))
      })
      .catch((err) => setError(messageOf(err)))
    return window.api.webBrowser.onChanged(setInfo)
  }, [])

  const act = async (action: () => Promise<string | void>): Promise<void> => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const message = await action()
      if (message) setNotice(message)
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setBusy(false)
    }
  }

  const connect = (): Promise<void> =>
    act(async () => {
      await window.api.connectors.connectTool('web')
      onDone(
        'Navegador conectado. Para os agentes usarem alguma conta sua, clique em "Abrir para entrar nas contas" no cartão dele.'
      )
    })

  const openLogin = (): Promise<void> =>
    act(async () => {
      setInfo(await window.api.webBrowser.openLogin())
      return 'O Chrome do The Tree abriu. Entre nas contas que quiser e feche a janela quando terminar.'
    })

  const setMode = (change: Partial<WebBrowserInfo['modes']>): Promise<void> =>
    act(async () => {
      if (info) setInfo(await window.api.webBrowser.setModes({ ...info.modes, ...change }))
    })

  const saveSites = (): Promise<void> =>
    act(async () => {
      const next = await window.api.webBrowser.setAllowedSites(sites.split(/[\n,;\s]+/))
      setInfo(next)
      setSites(next.allowedSites.join('\n'))
      return next.allowedSites.length
        ? 'Sites salvos. Com as contas, os agentes só abrem esses sites.'
        : 'Sem lista: com a sua autorização, os agentes abrem qualquer site com as contas.'
    })

  const signOut = (): Promise<void> =>
    act(async () => {
      setConfirming(false)
      setInfo(await window.api.webBrowser.signOutAll())
      return 'Pronto: o navegador do The Tree saiu de todas as contas.'
    })

  const missing = info !== null && info.browser === null

  return (
    <div className="key-form">
      <p>
        Os agentes abrem sites no Chrome, sem janela e sem conta nenhuma, como numa janela
        anônima. Para sites que pedem as suas contas (Search Console, Google Ads e outras), você
        entra nelas uma vez, num Chrome só do The Tree, e autoriza cada endereço.
      </p>
      <p className="text-caption">
        A sua senha nunca passa pelo The Tree nem pela IA: você mesmo entra, na janela do Chrome.
        Usar as contas pede a sua autorização mesmo com o bypass ligado: um cartão para ler e outro
        para clicar e escrever.
      </p>
      {missing && (
        <p className="notice" role="alert">
          O Google Chrome não foi encontrado neste computador. Instale o Chrome para usar este
          conector.
        </p>
      )}

      {editing && info && (
        <>
          <ul className="settings-list">
            <ModeRow
              name="Abrir sites sem as contas"
              description="O jeito normal. Nada fica guardado depois."
              on={info.modes.public}
              disabled={busy}
              onChange={(on) => void setMode({ public: on })}
            />
            <ModeRow
              name="Usar as suas contas"
              description="Só nos endereços que você autorizar em cada conversa."
              on={info.modes.accounts}
              disabled={busy}
              onChange={(on) => void setMode({ accounts: on })}
            />
          </ul>
          <div className="web-login">
            <span className="form-field__label">Contas abertas neste navegador</span>
            <span className="text-caption">
              {info.running === 'visible'
                ? 'Janela aberta. Entre nas contas e feche a janela do Chrome quando terminar.'
                : info.accounts.length
                  ? info.accounts.join(', ')
                  : 'Nenhuma ainda. Abra o navegador e entre nas contas que os agentes vão usar.'}
            </span>
            <p className="text-caption">
              Se o Chrome perguntar se quer iniciar sessão no Chrome, escolha &quot;Usar o Chrome
              sem uma conta&quot;: basta entrar nos sites.
            </p>
            <div className="key-form__actions">
              <Button
                variant="accent"
                icon="login"
                disabled={busy || missing}
                onClick={() => void openLogin()}
              >
                Abrir para entrar nas contas
              </Button>
            </div>
          </div>

          <label className="form-field">
            <span className="form-field__label">Sites permitidos com as contas (opcional)</span>
            <textarea
              className="field web-login__sites"
              rows={3}
              spellCheck={false}
              placeholder={'google.com\nads.google.com'}
              value={sites}
              onChange={(event) => setSites(event.target.value)}
            />
            <span className="form-field__hint">
              Um por linha. Vazio = qualquer site, com a sua autorização.
            </span>
          </label>
          <div className="key-form__actions">
            <Button disabled={busy} onClick={() => void saveSites()}>
              Salvar sites
            </Button>
          </div>

          {confirming ? (
            <div className="settings-confirm">
              <p className="settings-row__name">Sair de todas as contas?</p>
              <p className="text-caption">
                O navegador do The Tree é apagado: você sai de todas as contas dele e as abas
                abertas pelos agentes fecham. O seu Chrome normal não muda.
              </p>
              <div className="key-form__actions">
                <Button variant="accent" disabled={busy} onClick={() => void signOut()}>
                  Sair de todas
                </Button>
                <Button onClick={() => setConfirming(false)}>Cancelar</Button>
              </div>
            </div>
          ) : (
            <div className="key-form__actions">
              <Button disabled={busy} onClick={() => setConfirming(true)}>
                Sair de todas as contas
              </Button>
            </div>
          )}
        </>
      )}

      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      {notice && <p className="success-note">{notice}</p>}
      <div className="key-form__actions">
        {!editing && (
          <Button variant="accent" disabled={busy || missing} onClick={() => void connect()}>
            Conectar
          </Button>
        )}
        <Button onClick={onCancel}>{editing ? 'Fechar' : 'Cancelar'}</Button>
      </div>
    </div>
  )
}

function ModeRow({
  name,
  description,
  on,
  disabled,
  onChange
}: {
  name: string
  description: string
  on: boolean
  disabled: boolean
  onChange(on: boolean): void
}) {
  return (
    <li className="settings-row">
      <div className="card__body">
        <span className="settings-row__name">{name}</span>
        <span className="text-caption">{description}</span>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={name}
        className="switch switch--accent"
        disabled={disabled}
        onClick={() => onChange(!on)}
      >
        {on ? 'Ligado' : 'Desligado'}
        <span className="switch__track">
          <span className="switch__thumb" />
        </span>
      </button>
    </li>
  )
}

type Draft = ConnectorInput & { password: string }

/** Formulário do Gmail (ou de um SMTP antigo, ao editar). */
function SmtpForm({
  editing,
  onSaved,
  onCancel
}: {
  editing: Connector | null
  onSaved(): void
  onCancel(): void
}) {
  const [draft, setDraft] = useState<Draft>(() =>
    editing
      ? { ...editing, password: '' }
      : { ...GMAIL_PRESET, user: '', fromName: '', password: '' }
  )
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const isGmail = draft.host === GMAIL_PRESET.host

  const save = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      const { password, ...rest } = draft
      await window.api.connectors.save(password ? { ...rest, password } : rest)
      onSaved()
    } catch (err) {
      setError(messageOf(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      className="key-form"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      {isGmail && !editing && (
        <p className="text-caption">
          O Gmail pede uma <strong>senha de app</strong> (não a sua senha normal). Ela exige a
          verificação em duas etapas ligada. Gere em{' '}
          <a
            className="link"
            href="https://myaccount.google.com/apppasswords"
            target="_blank"
            rel="noreferrer"
          >
            myaccount.google.com/apppasswords
          </a>{' '}
          e cole abaixo.
        </p>
      )}
      <div className="form-grid">
        <label className="form-field">
          <span className="form-field__label">Nome do conector</span>
          <input
            className="field"
            value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </label>
        <label className="form-field">
          <span className="form-field__label">{isGmail ? 'Seu endereço Gmail' : 'Usuário'}</span>
          <input
            className="field"
            type={isGmail ? 'email' : 'text'}
            autoComplete="off"
            value={draft.user}
            placeholder={isGmail ? 'voce@gmail.com' : ''}
            onChange={(e) => setDraft({ ...draft, user: e.target.value })}
          />
        </label>
        <label className="form-field">
          <span className="form-field__label">Nome de quem envia (opcional)</span>
          <input
            className="field"
            value={draft.fromName}
            onChange={(e) => setDraft({ ...draft, fromName: e.target.value })}
          />
        </label>
        <label className="form-field">
          <span className="form-field__label">{isGmail ? 'Senha de app' : 'Senha'}</span>
          <input
            className="field"
            type="password"
            autoComplete="new-password"
            value={draft.password}
            placeholder={editing ? 'Deixe em branco para manter a senha salva' : ''}
            onChange={(e) => setDraft({ ...draft, password: e.target.value })}
          />
        </label>
        {!isGmail && (
          <>
            <label className="form-field">
              <span className="form-field__label">Servidor SMTP</span>
              <input
                className="field"
                value={draft.host}
                onChange={(e) => setDraft({ ...draft, host: e.target.value })}
              />
            </label>
            <div className="form-row">
              <label className="form-field">
                <span className="form-field__label">Porta</span>
                <input
                  className="field"
                  type="number"
                  value={draft.port}
                  onChange={(e) => setDraft({ ...draft, port: Number(e.target.value) })}
                />
              </label>
              <label className="form-field">
                <span className="form-field__label">Segurança</span>
                <select
                  className="field"
                  value={draft.security}
                  onChange={(e) =>
                    setDraft({ ...draft, security: e.target.value as Draft['security'] })
                  }
                >
                  <option value="starttls">STARTTLS (porta 587)</option>
                  <option value="ssl">SSL/TLS (porta 465)</option>
                </select>
              </label>
            </div>
          </>
        )}
      </div>
      <p className="text-caption">
        A senha fica criptografada no cofre do Windows e só é usada na hora de enviar.
      </p>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      <div className="key-form__actions">
        <Button type="submit" variant="accent" disabled={saving}>
          {saving ? 'Salvando…' : 'Salvar'}
        </Button>
        <Button onClick={onCancel}>Cancelar</Button>
      </div>
    </form>
  )
}
