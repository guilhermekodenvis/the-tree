// Isolamento do código das automações (regra S20): condições, variáveis, listas e as
// {{expressões}} rodam numa página do Chromium em caixa de areia (sandbox), que o Windows
// separa do resto: sem Node, sem disco, sem rede e sem falar com o app. É a mesma barreira
// que protege o computador de um site qualquer.
//
// - Uma página por execução, num processo só dela: uma automação não vê a outra.
// - Para dentro vai o texto do código e das variáveis; para fora volta só texto, com tamanho
//   máximo, lido como JSON aqui. Quem está lá dentro escolhe o que devolve, e mais nada.
// - Tempo e memória são medidos daqui: a página que passar é destruída.
// - Não abriu? O passo falha. Nunca há um "modo antigo" para onde voltar.
//
// É uma WebContentsView solta, sem janela: assim ela não recebe os avisos que o app manda
// para todas as janelas (broadcast), que levam dados dos projetos.
import { constants, setPriority } from 'node:os'
import { app, session, WebContentsView, type Session, type WebContents } from 'electron'

/** Tempo máximo de um trecho de código. */
export const TIMEOUT_MS = 2000
/** Abrir a página costuma levar menos de um segundo; isto é para quando algo deu errado. */
const OPEN_TIMEOUT_MS = 15_000
const MAX_MEMORY_KB = 512 * 1024
/** Tamanho máximo do valor que volta (texto). */
export const MAX_RESULT = 5_000_000

export interface Cell {
  /** Roda o código com as variáveis do fluxo e devolve o valor dele. */
  evaluate(code: string, vars: Record<string, unknown>): Promise<unknown>
  close(): void
}

// A página vem do próprio app, por um endereço que só existe nesta sessão. Ele não é dos que o
// Chromium trata como site: a página fica sem origem, e sem origem não guarda nada.
const SCHEME = 'isolado'
const PAGE = `${SCHEME}://pagina/`
// O "sandbox" tira as janelas: avisos, imprimir (que o disableDialogs não barra) e abas novas.
// "allow-same-origin" não dá origem à página (ela não tem); só deixa os quadros dela, onde os
// trechos rodam, continuarem ao alcance.
const POLICY =
  "default-src 'none'; script-src 'unsafe-eval'; sandbox allow-scripts allow-same-origin"

// O Electron nunca joga fora uma sessão criada: elas são reaproveitadas, uma por vez.
const free: Session[] = []
let sessions = 0

/** Páginas abertas. Sem guardar a view, o coletor de lixo a leva, e a página fecha no meio. */
const open = new Set<WebContentsView>()

/** Sessão só na memória e sem saída nenhuma. */
async function takeSession(): Promise<Session> {
  const ready = free.pop()
  if (ready) return ready
  const made = session.fromPartition(`isolado-${++sessions}`, { cache: false })
  made.protocol.handle(
    SCHEME,
    () =>
      new Response('<!doctype html><title>isolado</title>', {
        headers: { 'content-type': 'text/html', 'content-security-policy': POLICY }
      })
  )
  // Tudo cancelado, menos a própria página.
  made.webRequest.onBeforeRequest(({ url }, callback) => callback({ cancel: url !== PAGE }))
  made.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  made.setPermissionCheckHandler(() => false)
  made.setDevicePermissionHandler(() => false)
  made.on('will-download', (event) => event.preventDefault())
  // Porta 9: ninguém responde. Vale para o que não passa pelo webRequest (nomes, WebRTC).
  await made.setProxy({ proxyRules: 'http://127.0.0.1:9', proxyBypassRules: '<-loopback>' })
  return made
}

/**
 * O programa de um trecho. Cada um roda num quadro novo, para o que um deixa em globais, ou troca
 * (JSON, Array...), não chegar sem querer ao seguinte. **Não é barreira entre trechos da mesma
 * execução**: um que queira alcança a página em volta (`parent`) e muda o que o próximo devolve.
 * Para fora da execução, nada sai. Por isso o passo de e-mail começa com uma página nova. As variáveis entram como parâmetros, e não como
 * globais, porque uma página já tem os nomes dela: "name", "status", "location".
 *
 * As últimas linhas não chamam nada que o código possa ter trocado: `'' + x` é sempre texto.
 */
function program(code: string, vars: Record<string, unknown>): string {
  const inside = `(() => {
    const vars = JSON.parse(${JSON.stringify(JSON.stringify(vars))})
    const code = ${JSON.stringify(code.trim())}
    const stringify = JSON.stringify
    const names = Object.keys(vars).filter((name) => {
      try { new Function(name, ''); return /^[^\\s,=/{}()\\[\\].]+$/.test(name) } catch { return false }
    })
    let run
    // Primeiro como expressão ("palavras.length > 3"); se não der, como bloco com return.
    try { run = new Function(...names, 'return (' + code + '\\n)') } catch {
      try { run = new Function(...names, 'return (() => {\\n' + code + '\\n})()') } catch (err) {
        return 's' + err.message
      }
    }
    try {
      const value = run.apply(vars, names.map((name) => vars[name]))
      if (typeof value === 'function') return 'f'
      return 'v' + (stringify(value) ?? 'null')
    } catch (err) {
      return 'e' + (err && err.message !== undefined ? err.message : err)
    }
  })()`
  return `{
    const frame = document.createElement('iframe')
    document.documentElement.append(frame)
    let out
    try { out = frame.contentWindow.eval(${JSON.stringify(inside)}) } catch (err) { out = 'e' + err }
    frame.remove()
    const text = '' + out
    text.length > ${MAX_RESULT} ? 'g' : text
  }`
}

/** Lê o que voltou. Vem de um lugar hostil: só aceita texto, e o texto só vira dado. */
function read(raw: unknown, code: string): unknown {
  const what = `"${code.trim().slice(0, 80)}"`
  if (typeof raw !== 'string') throw new Error(`Erro no código ${what}: resposta inválida.`)
  if (raw.length > MAX_RESULT) raw = 'g'
  const body = (raw as string).slice(1)
  switch ((raw as string)[0]) {
    case 'v':
      try {
        return JSON.parse(body)
      } catch {
        throw new Error(`Erro no código ${what}: o valor devolvido não é válido.`)
      }
    case 'e':
      throw new Error(`Erro no código ${what}: ${body.slice(0, 500)}`)
    case 's':
      throw new Error(`Código com erro de sintaxe: ${body.slice(0, 500)}`)
    case 'f':
      throw new Error('O código devolveu uma função, não um valor.')
    case 'g':
      throw new Error(`O código ${what} devolveu um valor grande demais.`)
    default:
      throw new Error(`Erro no código ${what}: resposta inválida.`)
  }
}

/** Tranca a página: ela não navega, não abre nada e não pergunta nada ao dono. */
function lock(page: WebContents): void {
  const stop = (event: { preventDefault(): void }): void => event.preventDefault()
  page.on('will-navigate', stop)
  page.on('will-frame-navigate', stop)
  page.on('will-redirect', stop)
  page.on('will-attach-webview', stop)
  page.on('login', stop)
  page.on('select-bluetooth-device', stop)
  page.setWindowOpenHandler(() => ({ action: 'deny' }))
  page.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  page.setAudioMuted(true)
}

const within = <T>(work: Promise<T>, ms: number, message: string): Promise<T> => {
  let timer: NodeJS.Timeout
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

/** Prioridade comum para o processo da página. */
function raise(page: WebContents): void {
  try {
    const pid = page.isDestroyed() ? 0 : page.getOSProcessId()
    // Zero seria o próprio app.
    if (pid > 0) setPriority(pid, constants.priority.PRIORITY_NORMAL)
  } catch {
    // O processo pode ter acabado de fechar.
  }
}

// Uma página pronta de antemão, enquanto alguma automação roda: com o computador cheio, abrir
// levou de 3 a 10 segundos. É a mesma página, com as mesmas conferências, que ainda não rodou
// código nenhum; serve a uma execução só, e nunca volta para cá depois de usada.
let spare: Promise<Built> | null = null
let wanted = 0
let leaving: NodeJS.Timeout | undefined
/** Quanto a página pronta espera a próxima execução, para não ocupar memória à toa. */
const SPARE_MS = 60_000

function prepare(): void {
  if (spare) return
  const made = build()
  spare = made
  // Não abriu: quem precisar tenta de novo, e é ele quem recebe o erro.
  made.catch(() => {
    if (spare === made) spare = null
  })
}

/** Começou (true) ou terminou (false) uma execução com código. */
export function keepReady(on: boolean): void {
  wanted = Math.max(0, wanted + (on ? 1 : -1))
  clearTimeout(leaving)
  if (wanted > 0) return prepare()
  leaving = setTimeout(() => {
    void spare?.then((cell) => cell.close()).catch(() => undefined)
    spare = null
  }, SPARE_MS)
  leaving.unref()
}

/** A pronta, ou uma nova se não há, ou se ela fechou enquanto esperava. */
async function take(): Promise<Built> {
  const ready = spare
  spare = null
  const cell = await ready?.catch(() => null)
  return cell?.alive() ? cell : build()
}

/** Abre a página isolada. Erro se algo não abrir ou algum bloqueio não ligar: nunca há outro jeito. */
export async function openCell(): Promise<Cell> {
  try {
    const cell = await take()
    if (wanted > 0) prepare()
    return cell
  } catch (err) {
    throw new Error(`O código não rodou: o isolamento não abriu (${(err as Error).message}).`)
  }
}

interface Built extends Cell {
  /** Ainda aberta, com o processo no ar. */
  alive(): boolean
}

async function build(): Promise<Built> {
  if (app.commandLine.hasSwitch('no-sandbox')) {
    throw new Error('ele está desligado neste computador, --no-sandbox')
  }
  const own = await takeSession()
  const view = new WebContentsView({
    webPreferences: {
      session: own,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      webSecurity: true,
      webviewTag: false,
      devTools: false,
      disableDialogs: true,
      images: false,
      webgl: false,
      spellcheck: false,
      backgroundThrottling: false
    }
  })
  open.add(view)
  const page = view.webContents
  let closed = false
  let why = 'o isolamento fechou.'
  /** Trechos rodando agora: com algum preso, só encerrando o processo. */
  let running = 0
  let onGone: (err: Error) => void = () => undefined
  const gone = new Promise<never>((_resolve, reject) => (onGone = reject))
  gone.catch(() => undefined)

  const close = (reason = why): void => {
    if (closed) return
    closed = true
    open.delete(view)
    why = reason
    onGone(new Error(reason))
    // Uma página presa num laço não responde a um pedido para fechar: o processo é encerrado.
    if (!page.isDestroyed()) {
      if (running > 0) page.forcefullyCrashRenderer()
      page.close()
    }
    // A página não tem endereço próprio e não guarda nada; limpar é por garantia.
    void Promise.all([own.clearStorageData(), own.clearCache()]).then(
      () => free.push(own),
      () => undefined
    )
  }

  // Página que ninguém vê nasce na prioridade mais baixa do Windows: com o computador ocupado
  // ela não anda, e um código simples passaria do tempo. Vale desde que o processo aparece.
  const wake = setInterval(() => raise(page), 25)

  try {
    lock(page)
    page.on('render-process-gone', () => close('O código foi interrompido: ele derrubou o isolamento.'))
    await within(page.loadURL(PAGE), OPEN_TIMEOUT_MS, 'demorou demais')
    page.on('did-start-navigation', (event) => {
      if (event.isMainFrame && !event.isSameDocument) close('O código foi interrompido: ele tentou sair da página.')
    })
    const inside = await within(
      page.mainFrame.executeJavaScript(`typeof process + typeof require + self.origin`),
      OPEN_TIMEOUT_MS,
      'não respondeu'
    )
    if (inside !== 'undefinedundefinednull') throw new Error('os bloqueios não ligaram')
  } catch (err) {
    close()
    throw err
  } finally {
    clearInterval(wake)
  }
  raise(page)

  const pid = page.getOSProcessId()
  const memory = (): number =>
    app.getAppMetrics().find((m) => m.pid === pid)?.memory.workingSetSize ?? 0

  return {
    close,
    alive: () => !closed && !page.isDestroyed() && !page.isCrashed(),
    async evaluate(code, vars) {
      if (closed) throw new Error(why)
      running++
      const timer = setTimeout(
        () => close(`O código passou de ${TIMEOUT_MS / 1000} s (laço infinito?).`),
        TIMEOUT_MS
      )
      const guard = setInterval(() => {
        if (memory() > MAX_MEMORY_KB) close('O código foi interrompido: usou memória demais.')
      }, 100)
      try {
        const raw: unknown = await Promise.race([page.mainFrame.executeJavaScript(program(code, vars)), gone])
        return read(raw, code)
      } finally {
        running--
        clearTimeout(timer)
        clearInterval(guard)
      }
    }
  }
}
