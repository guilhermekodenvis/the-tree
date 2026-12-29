// Contas de mentira para testar o navegador com contas sem entrar em conta nenhuma:
//
//   npm run teste -- --simular-contas
//
// Existem só três sites, servidos por este computador e só para o navegador do The Tree:
//   http://contas.teste   a tela de login: o botão "Entrar" entra (não há senha)
//   http://painel.teste   pede login; dentro, tem um botão que "publica" um anúncio
//   http://outro.teste    um site público, com um link para o painel
// "Abrir para entrar nas contas" abre contas.teste no lugar do Google. Os cartões, o filtro de
// sites e a trava de rede são os de verdade: só o endereço ".teste" é inventado.
//
// Nunca existe no app instalado, por três travas: o build de produção não traz este arquivo
// (import.meta.env.DEV em index.ts), o app empacotado recusa, e falta a variável que só
// scripts/teste.mjs define. tests/simulador.test.ts confere as três.
import { createServer } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { network } from './net-guard'
import { simulateAccounts } from './web'

export const SIM_ARG = '--simular-contas'
export const SIM_ENV = 'THE_TREE_TESTE'

/** Só na instância de teste, e só quando pedido. */
export function wanted(
  packaged: boolean,
  argv: string[],
  env: NodeJS.ProcessEnv,
  arg = SIM_ARG
): boolean {
  return !packaged && env[SIM_ENV] === '1' && argv.includes(arg)
}

const DAYS_30 = 30 * 24 * 60 * 60
/** Endereço público de ninguém: a trava o aceita, e daqui ele leva ao servidor de mentira. */
const FAKE_IP = '1.2.3.4'

const page = (title: string, body: string): string =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{font:16px system-ui;margin:3rem}</style><h1>${title}</h1>${body}`

interface Answer {
  to?: string
  cookie?: string
  body?: string
}

/** O que cada site de mentira responde. */
export function answer(host: string, path: string, logged: boolean): Answer {
  const keep = `Path=/; HttpOnly; Max-Age=${DAYS_30}`
  if (host === 'contas.teste') {
    if (path === '/entrou') return { to: 'http://painel.teste/entrou', cookie: `conta=1; ${keep}` }
    return {
      body: page(
        'Contas de teste',
        '<form action="/entrou"><p>Não há senha: é uma conta de mentira.</p><button>Entrar</button></form>'
      )
    }
  }
  if (host === 'painel.teste') {
    if (path === '/entrou') return { to: 'http://painel.teste/', cookie: `sessao=1; ${keep}` }
    if (!logged) return { to: 'http://contas.teste/login' }
    return {
      body: page(
        'Painel de anúncios',
        `<p>Conta: Pessoa de Teste</p><p id="s">Anúncio: rascunho</p>
         <button onclick="s.textContent='Anúncio: publicado'">Publicar</button>
         <p><a href="http://outro.teste/">Ir para outro site</a></p>`
      )
    }
  }
  return {
    body: page(
      'Outro site',
      `<p>${logged ? 'Conta: Pessoa de Teste' : 'Sem conta'}</p><p><a href="http://painel.teste/">Ir para o painel</a></p>`
    )
  }
}

export async function startSimulator(): Promise<void> {
  const server = createServer((req, res) => {
    const host = (req.headers.host ?? '').split(':')[0]
    const { to, cookie, body = '' } = answer(host, req.url?.split('?')[0] ?? '/', /sessao=1/.test(req.headers.cookie ?? ''))
    if (cookie) res.setHeader('set-cookie', cookie)
    if (to) res.writeHead(302, { location: to })
    else res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const real = { ...network }
  network.lookup = async (host) => (/\.teste$/i.test(host) ? [FAKE_IP] : real.lookup(host))
  network.dial = (ip, to) => (ip === FAKE_IP ? connect(port, '127.0.0.1') : real.dial(ip, to))
  simulateAccounts({
    start: 'http://contas.teste/login',
    // A janela do dono não passa pela trava: o próprio Chrome precisa saber onde ficam os sites.
    args: [`--host-resolver-rules=MAP *.teste 127.0.0.1:${port}`]
  })
  console.log('Contas de mentira ligadas: contas.teste, painel.teste e outro.teste.')
}
