// Cadastro de MCPs (em Conectores): colar a configuração que vem nas instruções do
// MCP ou preencher à mão. Ao colar, o formulário aparece preenchido para conferir.
//
// O formulário recebe rascunhos prontos (`initial`), para um dia ser preenchido por
// código (ex.: "instalar pelo link com um agente", previsto para a 1.3).
//
// Valores de variáveis e cabeçalhos são secretos por padrão: vão para o cofre do
// Windows e nunca voltam para a tela, que só mostra que estão guardados.
import { useEffect, useState } from 'react'
import {
  McpConfigError,
  emptyDraft,
  parseMcpConfig,
  slugify,
  uniqueName,
  type McpDraft,
  type McpEntryDraft,
  type McpServerInfo,
  type McpTestResult
} from '../../../../shared/mcp'
import { messageOf } from '../../lib/errors'
import { Button, IconButton } from '../ui/Button'
import { Tabs } from '../ui/Tabs'

const NEXT_CONVERSATIONS = 'Vale para as próximas conversas.'

/** Rascunho na tela: o nome interno acompanha o nome até ser mudado à mão. */
interface Item {
  key: number
  draft: McpDraft
  nameTouched: boolean
  error: string | null
}

let nextKey = 1
const item = (draft: McpDraft, nameTouched: boolean): Item => ({
  key: nextKey++,
  draft,
  nameTouched,
  error: null
})

// ---- Adicionar ------------------------------------------------------------------------

export function McpAddView({
  taken,
  initial,
  onSaved,
  onCancel
}: {
  /** Nomes internos já usados por outros MCPs. */
  taken: string[]
  /** Rascunhos prontos (ex.: preenchidos por código); sem eles, começa pelas abas. */
  initial?: McpDraft[]
  onSaved(message: string): void
  onCancel(): void
}) {
  const [mode, setMode] = useState<'paste' | 'manual'>('paste')
  const [text, setText] = useState('')
  const [readError, setReadError] = useState<string | null>(null)
  const [items, setItems] = useState<Item[] | null>(() =>
    initial && initial.length > 0 ? initial.map((d) => item(d, true)) : null
  )

  const read = (value: string): void => {
    setReadError(null)
    try {
      setItems(parseMcpConfig(value, taken).map((d) => item(d, false)))
    } catch (err) {
      setItems(null)
      setReadError(err instanceof McpConfigError ? err.message : messageOf(err))
    }
  }

  if (items) {
    return (
      <DraftList
        items={items}
        taken={taken}
        onChange={setItems}
        onSaved={onSaved}
        onBack={() => setItems(null)}
        onCancel={onCancel}
      />
    )
  }

  return (
    <div className="key-form">
      <Tabs<'paste' | 'manual'>
        label="Como adicionar o MCP"
        active={mode}
        onChange={setMode}
        tabs={[
          { id: 'paste', label: 'Colar configuração' },
          { id: 'manual', label: 'Preencher à mão' }
        ]}
      />
      {mode === 'paste' ? (
        <>
          <p className="text-caption">
            Cole a configuração que vem nas instruções do MCP (o trecho com &quot;mcpServers&quot;,
            &quot;servers&quot;, &quot;command&quot; ou &quot;url&quot;). Dá para colar vários de uma
            vez.
          </p>
          <textarea
            className="field mcp-paste"
            spellCheck={false}
            aria-label="Configuração do MCP"
            placeholder={'{\n  "mcpServers": {\n    "nome": { "command": "npx", "args": ["-y", "pacote"] }\n  }\n}'}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onPaste={(event) => {
              const pasted = event.clipboardData.getData('text')
              // Colou num campo vazio: já lê, sem precisar de mais um clique.
              if (!text.trim() && pasted.trim()) {
                event.preventDefault()
                setText(pasted)
                read(pasted)
              }
            }}
          />
          {readError && (
            <p className="notice" role="alert">
              {readError}
            </p>
          )}
          <div className="key-form__actions">
            <Button variant="accent" disabled={!text.trim()} onClick={() => read(text)}>
              Ler configuração
            </Button>
            <Button onClick={onCancel}>Cancelar</Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-caption">
            Preencha os dados do MCP: um comando que roda neste computador (local) ou um endereço
            na internet (remoto).
          </p>
          <div className="key-form__actions">
            <Button variant="accent" onClick={() => setItems([item(emptyDraft(), false)])}>
              Abrir formulário
            </Button>
            <Button onClick={onCancel}>Cancelar</Button>
          </div>
        </>
      )}
    </div>
  )
}

/** Um ou mais formulários (vários quando a configuração colada tinha vários MCPs). */
function DraftList({
  items,
  taken,
  onChange,
  onSaved,
  onBack,
  onCancel
}: {
  items: Item[]
  taken: string[]
  onChange(items: Item[]): void
  onSaved(message: string): void
  onBack(): void
  onCancel(): void
}) {
  const [saving, setSaving] = useState(false)

  const update = (key: number, change: Partial<Item>): void =>
    onChange(items.map((it) => (it.key === key ? { ...it, ...change } : it)))

  const saveAll = async (): Promise<void> => {
    setSaving(true)
    let left = items
    const saved: string[] = []
    for (const it of items) {
      try {
        await window.api.mcp.save(it.draft)
        saved.push(it.draft.title)
        left = left.filter((other) => other.key !== it.key)
      } catch (err) {
        left = left.map((other) =>
          other.key === it.key ? { ...other, error: messageOf(err) } : other
        )
      }
    }
    setSaving(false)
    if (left.length === 0) {
      onSaved(
        saved.length === 1
          ? `MCP ${saved[0]} adicionado. ${NEXT_CONVERSATIONS} Use "Testar" no cartão para conferir.`
          : `${saved.length} MCPs adicionados. ${NEXT_CONVERSATIONS}`
      )
    } else {
      // Os que deram certo saem da lista; os outros ficam, com o erro.
      onChange(left)
    }
  }

  // Nomes internos dos outros rascunhos também contam como usados.
  const takenFor = (key: number): string[] => [
    ...taken,
    ...items.filter((it) => it.key !== key).map((it) => it.draft.name)
  ]

  return (
    <div className="key-form">
      {items.length > 1 && (
        <p className="text-caption">
          A configuração tinha {items.length} MCPs. Confira cada um; dá para remover os que não
          quiser.
        </p>
      )}
      {items.map((it) => (
        <div key={it.key} className="mcp-draft">
          {items.length > 1 && (
            <div className="mcp-draft__header">
              <span className="settings-row__name">{it.draft.title || 'MCP sem nome'}</span>
              <IconButton
                icon="dismiss"
                label="Não adicionar este"
                onClick={() => onChange(items.filter((other) => other.key !== it.key))}
              />
            </div>
          )}
          <DraftFields
            draft={it.draft}
            nameTouched={it.nameTouched}
            taken={takenFor(it.key)}
            onChange={(draft, nameTouched) =>
              update(it.key, { draft, nameTouched: nameTouched ?? it.nameTouched, error: null })
            }
          />
          {it.error && (
            <p className="notice" role="alert">
              {it.error}
            </p>
          )}
        </div>
      ))}
      <p className="text-caption">{NEXT_CONVERSATIONS}</p>
      <div className="key-form__actions">
        <Button
          variant="accent"
          disabled={saving || items.length === 0}
          onClick={() => void saveAll()}
        >
          {saving ? 'Salvando…' : items.length > 1 ? 'Adicionar todos' : 'Adicionar'}
        </Button>
        <Button onClick={onBack}>Voltar</Button>
        <Button onClick={onCancel}>Cancelar</Button>
      </div>
    </div>
  )
}

// ---- Editar ---------------------------------------------------------------------------

/** O formulário a partir de um MCP já cadastrado (secretos vêm vazios, "guardados"). */
export function draftFromInfo(info: McpServerInfo): McpDraft {
  const entry = (e: McpServerInfo['env'][number]): McpEntryDraft => ({
    name: e.name,
    value: e.secret ? '' : e.value,
    secret: e.secret,
    saved: e.saved
  })
  return {
    id: info.id,
    title: info.title,
    name: info.name,
    kind: info.kind,
    command: info.command,
    args: info.args,
    env: info.env.map(entry),
    url: info.url,
    transport: info.transport,
    headers: info.headers.map(entry),
    approval: info.approval
  }
}

export function McpEditView({
  server,
  taken,
  onSaved,
  onCancel
}: {
  server: McpServerInfo
  taken: string[]
  onSaved(message: string): void
  onCancel(): void
}) {
  const [draft, setDraft] = useState(() => draftFromInfo(server))
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const save = async (): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      await window.api.mcp.save(draft)
      onSaved(`MCP ${draft.title} salvo. ${NEXT_CONVERSATIONS}`)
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
      <DraftFields draft={draft} nameTouched taken={taken} onChange={(next) => setDraft(next)} />
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      <p className="text-caption">{NEXT_CONVERSATIONS}</p>
      <div className="key-form__actions">
        <Button type="submit" variant="accent" disabled={saving}>
          {saving ? 'Salvando…' : 'Salvar'}
        </Button>
        <Button onClick={onCancel}>Cancelar</Button>
      </div>
    </form>
  )
}

// ---- Campos ---------------------------------------------------------------------------

function DraftFields({
  draft,
  nameTouched,
  taken,
  onChange
}: {
  draft: McpDraft
  nameTouched: boolean
  taken: string[]
  onChange(draft: McpDraft, nameTouched?: boolean): void
}) {
  const set = (change: Partial<McpDraft>): void => onChange({ ...draft, ...change })
  const nameTaken = taken.includes(draft.name)

  return (
    <div className="mcp-form">
      <div className="form-grid">
        <label className="form-field">
          <span className="form-field__label">Nome</span>
          <input
            className="field"
            value={draft.title}
            maxLength={80}
            placeholder="Ex.: Busca da empresa"
            onChange={(event) => {
              const title = event.target.value
              // Enquanto não foi mudado à mão, o nome interno acompanha o nome.
              onChange(
                nameTouched ? { ...draft, title } : { ...draft, title, name: uniqueName(title, taken) }
              )
            }}
          />
        </label>
        <label className="form-field">
          <span className="form-field__label">Nome interno</span>
          <input
            className={`field ${nameTaken ? 'field--attention' : ''}`}
            value={draft.name}
            maxLength={40}
            spellCheck={false}
            onChange={(event) =>
              onChange(
                {
                  ...draft,
                  name: event.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 40)
                },
                true
              )
            }
            onBlur={() => {
              if (!draft.name) onChange({ ...draft, name: uniqueName(slugify(draft.title), taken) })
            }}
          />
          <span className="form-field__hint">
            {nameTaken
              ? 'Já existe um MCP com este nome interno. Escolha outro.'
              : 'Só letras minúsculas, números, "-" e "_". É como os agentes chamam o MCP.'}
          </span>
        </label>
        <label className="form-field">
          <span className="form-field__label">Tipo</span>
          <select
            className="field"
            value={draft.kind}
            onChange={(event) => set({ kind: event.target.value === 'remote' ? 'remote' : 'local' })}
          >
            <option value="local">Local (um comando neste computador)</option>
            <option value="remote">Remoto (um endereço na internet)</option>
          </select>
        </label>
        <label className="form-field">
          <span className="form-field__label">Autorização</span>
          <select
            className="field"
            value={draft.approval}
            onChange={(event) => set({ approval: event.target.value === 'allow' ? 'allow' : 'ask' })}
          >
            <option value="ask">Pedir autorização a cada uso</option>
            <option value="allow">Liberar sem perguntar</option>
          </select>
        </label>
      </div>

      {draft.kind === 'local' ? (
        <>
          <label className="form-field">
            <span className="form-field__label">Comando</span>
            <input
              className="field text-mono"
              value={draft.command}
              spellCheck={false}
              placeholder="Ex.: npx"
              onChange={(event) => set({ command: event.target.value })}
            />
          </label>
          <label className="form-field">
            <span className="form-field__label">Argumentos (um por linha)</span>
            <textarea
              className="field text-mono mcp-args"
              spellCheck={false}
              placeholder={'-y\n@empresa/mcp-servidor'}
              value={draft.args.join('\n')}
              onChange={(event) =>
                set({ args: event.target.value === '' ? [] : event.target.value.split('\n') })
              }
              onBlur={() => set({ args: draft.args.map((a) => a.trim()).filter(Boolean) })}
            />
          </label>
          <EntriesEditor
            label="Variáveis"
            addLabel="Adicionar variável"
            emptyText="Nenhuma."
            namePlaceholder="NOME"
            entries={draft.env}
            onChange={(env) => set({ env })}
          />
        </>
      ) : (
        <>
          <div className="form-grid">
            <label className="form-field">
              <span className="form-field__label">Endereço</span>
              <input
                className="field text-mono"
                value={draft.url}
                spellCheck={false}
                placeholder="https://"
                onChange={(event) => set({ url: event.target.value })}
              />
            </label>
            <label className="form-field">
              <span className="form-field__label">Protocolo</span>
              <select
                className="field"
                value={draft.transport}
                onChange={(event) => set({ transport: event.target.value === 'sse' ? 'sse' : 'http' })}
              >
                <option value="http">HTTP (o padrão atual)</option>
                <option value="sse">SSE (antigo)</option>
              </select>
            </label>
          </div>
          <EntriesEditor
            label="Cabeçalhos"
            addLabel="Adicionar cabeçalho"
            emptyText="Nenhum."
            namePlaceholder="Authorization"
            entries={draft.headers}
            onChange={(headers) => set({ headers })}
          />
        </>
      )}
    </div>
  )
}

/** Lista de nome = valor. Secreto: o valor vai para o cofre e não volta para a tela. */
function EntriesEditor({
  label,
  addLabel,
  emptyText,
  namePlaceholder,
  entries,
  onChange
}: {
  label: string
  addLabel: string
  emptyText: string
  namePlaceholder: string
  entries: McpEntryDraft[]
  onChange(entries: McpEntryDraft[]): void
}) {
  const set = (index: number, change: Partial<McpEntryDraft>): void =>
    onChange(entries.map((e, i) => (i === index ? { ...e, ...change } : e)))

  return (
    <div className="form-field">
      <span className="form-field__label">{label}</span>
      {entries.length === 0 && <span className="form-field__hint">{emptyText}</span>}
      {entries.map((entry, index) => {
        const attention = !!entry.needsValue && !entry.value
        return (
          <div key={index} className="mcp-entry">
            <div className="mcp-entry__row">
              <input
                className="field text-mono"
                aria-label={`Nome (${label})`}
                value={entry.name}
                spellCheck={false}
                placeholder={namePlaceholder}
                onChange={(event) => set(index, { name: event.target.value })}
              />
              <input
                className={`field text-mono ${attention ? 'field--attention' : ''}`}
                aria-label={`Valor de ${entry.name || 'sem nome'}`}
                type={entry.secret ? 'password' : 'text'}
                autoComplete="off"
                spellCheck={false}
                value={entry.value}
                placeholder={
                  entry.secret && entry.saved ? '••• guardado (digite para trocar)' : 'Valor'
                }
                onChange={(event) =>
                  set(index, {
                    value: event.target.value,
                    // Preenchido, o aviso de exemplo some.
                    ...(event.target.value ? { needsValue: undefined } : {})
                  })
                }
              />
              <label className="check mcp-entry__secret">
                <input
                  type="checkbox"
                  checked={entry.secret}
                  onChange={(event) =>
                    // Deixar de ser secreto pede o valor de novo: o guardado não volta.
                    set(index, { secret: event.target.checked, saved: false })
                  }
                />
                Secreto
              </label>
              <IconButton
                icon="delete"
                label={`Remover ${entry.name || 'linha'}`}
                onClick={() => onChange(entries.filter((_, i) => i !== index))}
              />
            </div>
            {attention && <span className="mcp-entry__hint">{entry.needsValue}</span>}
          </div>
        )
      })}
      <div>
        <Button
          icon="add"
          onClick={() => onChange([...entries, { name: '', value: '', secret: true, saved: false }])}
        >
          {addLabel}
        </Button>
      </div>
    </div>
  )
}

// ---- Testar ---------------------------------------------------------------------------

/** Conecta ao MCP e mostra as ferramentas (nome e descrição) ou o que fazer se falhar. */
export function McpTestView({ server, onClose }: { server: McpServerInfo; onClose(): void }) {
  const [state, setState] = useState<
    { status: 'testing' } | { status: 'ok'; result: McpTestResult } | { status: 'error'; message: string }
  >({ status: 'testing' })
  const [round, setRound] = useState(0)

  useEffect(() => {
    let alive = true
    setState({ status: 'testing' })
    window.api.mcp
      .test(server.id)
      .then((result) => alive && setState({ status: 'ok', result }))
      .catch((err) => alive && setState({ status: 'error', message: messageOf(err) }))
    return () => {
      alive = false
    }
  }, [server.id, round])

  return (
    <div className="key-form">
      {state.status === 'testing' && (
        <p className="text-caption">
          Conectando ao {server.title}… Um MCP local pode levar alguns segundos na primeira vez.
        </p>
      )}
      {state.status === 'error' && (
        <p className="notice mcp-error" role="alert">
          {state.message}
        </p>
      )}
      {state.status === 'ok' && (
        <>
          <p className="success-note">
            {state.result.tools.length === 1
              ? 'Funcionou: 1 ferramenta.'
              : `Funcionou: ${state.result.tools.length} ferramentas.`}
          </p>
          <ul className="mcp-tools">
            {state.result.tools.map((tool) => (
              <li key={tool.name} className="mcp-tools__item">
                <span className="text-mono mcp-tools__name">{tool.name}</span>
                {tool.description && <span className="text-caption">{tool.description}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="key-form__actions">
        <Button
          variant="accent"
          disabled={state.status === 'testing'}
          onClick={() => setRound((n) => n + 1)}
        >
          Testar de novo
        </Button>
        <Button onClick={onClose}>Fechar</Button>
      </div>
    </div>
  )
}
