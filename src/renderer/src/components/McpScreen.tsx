// Tela "MCP" do menu lateral: servidores de ferramentas de fora (MCPs) que os agentes
// do The Tree usam. Dentro do app só valem os MCPs cadastrados aqui (nada vem do
// Claude Code nem do Codex do computador). Formulários e teste em connections/McpForm.
//
// Usa o mesmo molde de "Modelos de IA" e "Conectores" (ConnectionsPage); o botão
// "Adicionar MCP" abre direto o formulário, já que só há um tipo para adicionar.
import { useCallback, useEffect, useState } from 'react'
import type { McpServerInfo } from '../../../shared/mcp'
import { powerKey } from '../../../shared/integrity'
import { messageOf } from '../lib/errors'
import { ConnectionsPage, type AddedItem, type NewItem } from './connections/ConnectionsPage'
import { McpAddView, McpEditView, McpTestView } from './connections/McpForm'

const NEW_VIEW = 'mcp:new'

export function McpScreen() {
  const [mcps, setMcps] = useState<McpServerInfo[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setMcps(await window.api.mcp.list())
  }, [])

  useEffect(() => {
    refresh().catch((err) => setError(messageOf(err)))
  }, [refresh])

  const added: AddedItem[] = (mcps ?? []).map((m) => ({
    key: m.id,
    powerKey: powerKey.one('mcp', m.id),
    logo: 'mcp',
    name: m.title,
    detail: [
      m.kind === 'local' ? 'MCP local' : 'MCP remoto',
      m.toolCount === null
        ? 'ainda não testado'
        : m.toolCount === 1
          ? '1 ferramenta'
          : `${m.toolCount} ferramentas`
    ].join(' · '),
    retype: m.addressChanged
      ? `O programa ou o endereço de "${m.title}" mudou. A chave não foi enviada.`
      : undefined,
    view: `edit:${m.id}`,
    removeWarning:
      'O MCP sai do The Tree e os agentes deixam de vê-lo nas próximas conversas. Nada é desinstalado do computador.',
    remove: () => window.api.mcp.remove(m.id),
    actions: [{ icon: 'play', label: 'Testar', view: `test:${m.id}` }]
  }))

  const available: NewItem[] = [
    {
      key: 'mcp',
      logo: 'mcp',
      name: 'MCP',
      description:
        'Ferramentas de fora para os agentes (Claude e ChatGPT): cole a configuração que vem nas instruções do MCP. Pode adicionar vários.',
      view: NEW_VIEW
    }
  ]

  const names = (exceptId?: string): string[] =>
    (mcps ?? []).filter((m) => m.id !== exceptId).map((m) => m.name)

  return (
    <ConnectionsPage
      title="MCP"
      caption="Ferramentas de fora para os agentes. Só os MCPs cadastrados aqui valem dentro do The Tree."
      addLabel="Adicionar MCP"
      addView={NEW_VIEW}
      addedTab="MCPs adicionados"
      newTab="Novo MCP"
      emptyIcon="server"
      emptyTitle="Nenhum MCP ainda"
      emptyText="Adicione um MCP colando a configuração que vem nas instruções dele."
      nothingNew="Pode adicionar quantos MCPs quiser."
      loading={mcps === null && !error}
      loadError={error}
      added={added}
      available={available}
      refresh={refresh}
      renderView={(view, context) => {
        const mcp = (mcps ?? []).find((m) => view === `edit:${m.id}` || view === `test:${m.id}`)
        if (mcp && view.startsWith('test:')) {
          return {
            title: `Testar ${mcp.title}`,
            body: <McpTestView server={mcp} onClose={() => context.done()} />
          }
        }
        if (mcp) {
          return {
            title: `Editar ${mcp.title}`,
            body: (
              <McpEditView
                server={mcp}
                taken={names(mcp.id)}
                onSaved={context.done}
                onCancel={context.cancel}
              />
            )
          }
        }
        return {
          title: 'Adicionar MCP',
          body: <McpAddView taken={names()} onSaved={context.done} onCancel={context.cancel} />
        }
      }}
    />
  )
}
