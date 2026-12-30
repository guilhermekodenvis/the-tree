// Ferramentas web_* dos agentes: o navegador (web.ts) com as regras de uso das contas do
// dono (web-access.ts). Quase todas devolvem o retrato da aba.
import * as projectSettings from '../projects/settings'
import { ownPorts } from './ports'
import type { Caller, Content, ToolDef } from './server'
import { modes } from './state'
import * as web from './web'
import { accessOf, accountsAllowed, publicGateOf, tell } from './web-access'

const json = (value: unknown): Content[] => [{ type: 'text', text: JSON.stringify(value, null, 1) }]

/** Quem está em cada sessão que usou as contas, para dizer ao dono de quem é a vez. */
const names = new Map<string, string>()

/** A resposta da aba. Com as contas, tela de login vira também uma linha para o dono. */
async function answer(caller: Caller, accounts: boolean, value: object): Promise<Content[]> {
  if (accounts && 'precisa_login' in value) {
    await tell(caller, 'Entre na sua conta em Conectores, Navegador. Depois mande "continuar".')
  }
  return json(value)
}

const tabAnswer = (caller: Caller, id: unknown, value: object): Promise<Content[]> =>
  answer(caller, web.usesAccounts(caller.owner, id), value)

/** Os dois jeitos de navegar que este projeto tem agora. */
export async function webAllowed(
  projectId: string
): Promise<{ public: boolean; accounts: boolean }> {
  const on = await modes()
  return {
    public: on.public && (await projectSettings.allows(projectId, 'web-public')),
    accounts: await accountsAllowed(projectId)
  }
}

/** O jeito desta chamada ainda vale? O dono pode ter bloqueado com a aba aberta. */
async function stillAllowed(caller: Caller, accounts: boolean): Promise<void> {
  const on = await webAllowed(caller.projectId)
  if (accounts ? on.accounts : on.public) return
  throw new Error(
    accounts
      ? 'O uso das contas do dono está desligado no app ou bloqueado neste projeto. Só ele libera.'
      : 'Navegar sem as contas está desligado no app ou bloqueado neste projeto. Só o dono libera.'
  )
}

const PORTRAIT =
  'Devolve o retrato atualizado da aba: title, url, text (texto visível) e elements (clicáveis e ' +
  'campos, cada um com ref).'
const ASKS = 'O app pode pedir a autorização do dono na primeira vez em cada endereço.'

const tab = { type: 'string', description: 'O tab_id devolvido por web_open (ex.: "aba-1").' }
const ref = { type: 'string', description: 'A ref do elemento no retrato (ex.: "e12").' }

function def(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
  run: ToolDef['run']
): ToolDef {
  return {
    connector: 'web',
    name,
    description,
    inputSchema: { type: 'object', properties, required },
    // Abrir e mexer podem esperar o dono; as outras respondem logo, e o sinal não atrapalha.
    waits: true,
    run
  }
}

/** Ferramenta que age numa aba já aberta. */
const onTab = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
  run: ToolDef['run']
): ToolDef =>
  def(name, description, { tab_id: tab, ...properties }, ['tab_id', ...required], async (args, caller, signal) => {
    await stillAllowed(caller, web.usesAccounts(caller.owner, args.tab_id))
    return run(args, caller, signal)
  })

export const WEB_TOOLS: ToolDef[] = [
  def(
    'web_open',
    'Abre um site numa aba nova do navegador, que continua aberta para as próximas ferramentas. Por ' +
      'padrão, sem conta nenhuma, como uma janela anônima; se você não tem bypass, o app pede ao dono ' +
      'na primeira vez em cada site. Com com_contas: true, usa as contas em que ' +
      'o dono entrou (Search Console, Google Ads etc.), e o app pede a autorização dele para cada ' +
      `endereço: use só quando o pedido dele precisa disso. Devolve tab_id. ${PORTRAIT} No máximo 3 ` +
      'abas por conversa; aba parada por 10 minutos fecha sozinha. Se a resposta trouxer ' +
      'precisa_login, NÃO tente entrar.',
    {
      url: { type: 'string', description: 'Endereço do site (com ou sem https://).' },
      com_contas: {
        type: 'boolean',
        description: 'Usar as contas do dono (padrão: não). Pede a autorização dele.'
      }
    },
    ['url'],
    async (args, caller, signal) => {
      const accounts = args.com_contas === true
      await stillAllowed(caller, accounts)
      if (accounts) {
        const other = web.accountsTakenFrom(caller.owner)
        if (other) {
          const name = names.get(other) ?? 'Outro agente'
          await tell(caller, `${name} está usando as suas contas. ${caller.actor} espera a vez.`)
        } else {
          if (names.size > 200) names.clear()
          names.set(caller.owner, caller.actor)
        }
      }
      try {
        return await answer(
          caller,
          accounts,
          await web.openTab(caller.owner, args.url, {
            access: accounts ? accessOf(caller) : null,
            gate: publicGateOf(caller),
            localPorts: async () => {
              const { localPorts } = await projectSettings.get(caller.projectId)
              return localPorts.filter((port) => !ownPorts().includes(port))
            },
            signal
          })
        )
      } catch (err) {
        if (err instanceof web.InternalAddress) {
          await tell(caller, 'O The Tree não abre endereços da sua rede.')
        }
        throw err
      }
    }
  ),
  onTab(
    'web_click',
    `Clica num elemento da aba (link, botão, aba, caixa de seleção). ${ASKS} ${PORTRAIT}`,
    { ref },
    ['ref'],
    async (args, caller, signal) =>
      tabAnswer(caller, args.tab_id, await web.click(caller.owner, args.tab_id, args.ref, signal))
  ),
  onTab(
    'web_type',
    'Escreve num campo da aba (substitui o que havia). Campos de senha são recusados: quem entra ' +
      `nas contas é o dono. ${ASKS} ${PORTRAIT}`,
    {
      ref,
      text: { type: 'string', description: 'O texto a escrever.' },
      submit: { type: 'boolean', description: 'Apertar Enter depois de escrever (padrão: não).' }
    },
    ['ref', 'text'],
    async (args, caller, signal) =>
      tabAnswer(
        caller,
        args.tab_id,
        await web.type(caller.owner, args.tab_id, args.ref, args.text, args.submit === true, signal)
      )
  ),
  onTab(
    'web_select',
    `Escolhe uma opção numa lista (elemento do tipo "lista", com "opcoes"). ${ASKS} ${PORTRAIT}`,
    {
      ref,
      option: { type: 'string', description: 'O texto da opção, como aparece em "opcoes".' }
    },
    ['ref', 'option'],
    async (args, caller, signal) =>
      tabAnswer(caller, args.tab_id, await web.select(caller.owner, args.tab_id, args.ref, args.option, signal))
  ),
  onTab(
    'web_scroll',
    'Rola a página para baixo ou para cima (ou até um elemento, com ref), para ver o que está fora ' +
      `da tela. ${PORTRAIT}`,
    {
      direction: { type: 'string', enum: ['down', 'up'], description: 'Padrão: down.' },
      ref: { type: 'string', description: 'Opcional: rolar até este elemento.' }
    },
    [],
    async (args, caller) =>
      tabAnswer(caller, args.tab_id, await web.scroll(caller.owner, args.tab_id, args.direction, args.ref))
  ),
  onTab('web_back', `Volta para a página anterior da aba. ${PORTRAIT}`, {}, [], async (args, caller) =>
    tabAnswer(caller, args.tab_id, await web.back(caller.owner, args.tab_id))
  ),
  onTab(
    'web_read',
    `Lê a aba de novo, sem fazer nada (útil depois de esperar a página carregar). ${PORTRAIT}`,
    {},
    [],
    async (args, caller) => json(await web.read(caller.owner, args.tab_id))
  ),
  onTab(
    'web_screenshot',
    'Tira um print (imagem JPEG) da aba, para ver gráficos e o visual da página.',
    { full_page: { type: 'boolean', description: 'A página inteira em vez da parte visível.' } },
    [],
    async (args, caller) => {
      const shot = await web.screenshot(caller.owner, args.tab_id, args.full_page === true)
      if (!('image' in shot)) return tabAnswer(caller, args.tab_id, shot)
      return [
        { type: 'image', data: shot.image, mimeType: 'image/jpeg' },
        { type: 'text', text: JSON.stringify({ title: shot.title, url: shot.url }) }
      ]
    }
  ),
  def(
    'web_close',
    'Fecha a aba quando não precisar mais dela.',
    { tab_id: tab },
    ['tab_id'],
    async (args, caller) => [{ type: 'text', text: web.close(caller.owner, args.tab_id) }]
  )
]
