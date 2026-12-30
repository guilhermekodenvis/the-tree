// O navegador dos agentes (regra S18): o Chrome do Windows, sem janela, de dois jeitos.
//
// - Sem as contas (o padrão): um Chrome à parte, com uma pasta temporária e um contexto
//   por conversa, como uma janela anônima. Some tudo quando a última aba fecha.
// - Com as contas: o perfil do The Tree, onde o dono entrou nas contas dele (Search
//   Console, Google Ads...). Quem decide se pode é web-access.ts (cartões do dono); aqui se
//   garante que só abre o que ele aprovou.
//
// Por que o Chrome de verdade e não o navegador do Electron: o Google recusa login em
// navegador embutido ("Este navegador ou app pode não ser seguro").
//
// Regras que não mudam:
// - Sem as contas também há quem decida (S29): cada site novo de um agente sem bypass pede o dono.
// - A senha nunca passa pela IA: quem entra nas contas é o dono, numa janela comum do Chrome,
//   que o app abre e não controla. Com controle ligado, o Chrome se declara automatizado
//   (navigator.webdriver) e o Google recusa o login. O controle só liga depois, sem janela.
// - Tela de login: com as contas, nem carrega. Em nenhum dos dois jeitos o agente clica,
//   escreve ou tira print nela (watch(), chamada por todas as ferramentas).
// - O perfil fica em <dados do app>/browser-profile, nunca no Chrome normal do dono.
// - O controle é por canal interno do processo (--remote-debugging-pipe), sem porta: uma porta
//   entregaria as contas a qualquer programa do computador.
// - Toda a rede passa por net-guard.ts: endereço deste computador ou da rede interna, não.
// - Downloads, pop-ups, diálogos e permissões (câmera, localização...) bloqueados. Se um
//   bloqueio não ligar, o navegador não abre.
import { app } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserContext, CDPSession, Page } from 'playwright-core'
import type { WebBrowserInfo } from '../../shared/types'
import { powerKey } from '../../shared/integrity'
import { closeAll, decided, isOff, openAll, type Power } from '../integrity/seal'
import { LOOPBACK, openGuard, type NetGuard } from './net-guard'

/** Abas por conversa (ou passo de automação) ao mesmo tempo. */
export const MAX_TABS = 3
/** Aba sem uso por este tempo fecha sozinha (e, com as contas, dá a vez a outro agente). */
const TAB_IDLE_MS = 10 * 60_000
/** Chrome sem abas dos agentes fecha depois deste tempo (libera memória). */
const BROWSER_IDLE_MS = 2 * 60_000
const LOAD_TIMEOUT_MS = 45_000
const ACTION_TIMEOUT_MS = 15_000
const MAX_TEXT = 8_000
const MAX_ELEMENTS = 150
/** Quantos endereços novos um só web_open pode ir pedindo ao dono, por redirecionamento. */
const MAX_HOPS = 4
const WINDOW = { width: 1366, height: 900 }

/** 'read' = abrir, ler, rolar e tirar print; 'act' = clicar, escrever e escolher. */
export type Level = 'read' | 'act'

/** Quem decide se um site abre sem as contas (web-access.ts, S29). Endereço exato. */
export interface Gate {
  mayRead(host: string): Promise<boolean>
  require(host: string, what: string, signal: AbortSignal): Promise<void>
}

/** Quem decide o uso das contas (web-access.ts). Endereço exato: "ads.google.com". */
export interface Access {
  /** Este agente pode carregar e ver este endereço agora? */
  mayRead(host: string): Promise<boolean>
  /** Garante a autorização, pedindo ao dono se faltar; erro se ele negar. */
  require(host: string, level: Level, what: string, signal: AbortSignal): Promise<void>
}

// ---------------------------------------------------------------------------
// Preferências (web-browser.json): sites permitidos e as contas vistas por último.

interface Stored {
  allowedSites: string[]
  accounts: string[]
}

let stored: Stored | null = null

const SITES_KEY = powerKey.one('sites', 'web')
const powersOf = (value: Stored): Power[] => [
  {
    key: SITES_KEY,
    kind: 'sites',
    value: value.allowedSites?.length ? value.allowedSites : null,
    projectId: null,
    name: 'Navegador'
  }
]
export const sitesPower = async (): Promise<Power> => powersOf(await load())[0]
export const resealSites = async (): Promise<void> => void (await update((current) => current))
/** A lista de sites permitidos mudou por fora (S21): as contas ficam de fora até o dono conferir. */
export const accountsHeld = async (): Promise<boolean> => (await load(), isOff(SITES_KEY))

function storeFile(): string {
  return join(app.getPath('userData'), 'web-browser.json')
}

export function profileDir(): string {
  return join(app.getPath('userData'), 'browser-profile')
}

async function load(): Promise<Stored> {
  if (stored) return stored
  try {
    const [raw] = openAll([JSON.parse(await readFile(storeFile(), 'utf8')) as Stored], powersOf)
    stored = {
      allowedSites: Array.isArray(raw.allowedSites) ? raw.allowedSites.filter(isString) : [],
      accounts: Array.isArray(raw.accounts) ? raw.accounts.filter(isString) : []
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    stored = { allowedSites: [], accounts: [] }
  }
  return stored
}

const isString = (value: unknown): value is string => typeof value === 'string'

// Uma gravação por vez: duas ao mesmo tempo poderiam deixar a mais velha por último.
let queue: Promise<unknown> = Promise.resolve()

function update(change: (current: Stored) => Stored): Promise<Stored> {
  const run = queue.then(async () => {
    const next = change(await load())
    const file = storeFile()
    const { items, done } = closeAll([next], powersOf)
    await writeFile(`${file}.tmp`, JSON.stringify(items[0], null, 2), 'utf8')
    await rename(`${file}.tmp`, file)
    stored = next
    done()
    return next
  })
  queue = run.catch(() => undefined)
  return run
}

/** "https://www.Google.com/x" ou "*.google.com" vira "google.com"; inválido vira null. */
export function cleanSite(raw: string): string | null {
  const text = raw.trim().toLowerCase().replace(/^\*\./, '')
  if (!text) return null
  try {
    const host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(text) ? text : `https://${text}`).hostname
    const site = host.replace(/^www\./, '')
    return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(site) ? site : null
  } catch {
    return null
  }
}

/** "https://Ads.Google.com/x" vira "ads.google.com", o endereço exato; inválido vira null. */
export function cleanHost(raw: string): string | null {
  const text = raw.trim().toLowerCase()
  const host = exactHost(/^https?:\/\//.test(text) ? text : `https://${text}`)
  return /^[a-z0-9.-]+\.[a-z0-9-]{2,}(:\d+)?$/.test(host) ? host : null
}

export async function setAllowedSites(sites: string[]): Promise<void> {
  const clean = [...new Set(sites.map(cleanSite).filter((s): s is string => !!s))].slice(0, 50)
  decided(SITES_KEY)
  await update((current) => ({ ...current, allowedSites: clean }))
}

function siteAllowed(host: string, allowed: string[]): boolean {
  if (allowed.length === 0) return true
  const h = host.toLowerCase()
  return allowed.some((site) => h === site || h.endsWith(`.${site}`))
}

// ---------------------------------------------------------------------------
// O Chrome do computador.

function browserPath(): { path: string; name: string } | null {
  const programs = [
    process.env['PROGRAMFILES'],
    process.env['PROGRAMFILES(X86)'],
    process.env['LOCALAPPDATA']
  ].filter(isString)
  for (const base of programs) {
    const path = join(base, 'Google', 'Chrome', 'Application', 'chrome.exe')
    if (existsSync(path)) return { path, name: 'Google Chrome' }
  }
  // Sem Chrome, o Edge (também Chromium e aceito pelo Google para login).
  for (const base of programs) {
    const path = join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
    if (existsSync(path)) return { path, name: 'Microsoft Edge' }
  }
  return null
}

export const NO_BROWSER =
  'O navegador usa o Google Chrome, que não foi encontrado neste computador. Instale o Chrome e tente de novo.'
const WINDOW_OPEN =
  'O dono está com a janela das contas aberta. As contas só ficam disponíveis quando ele fechar essa janela. Sem as contas (sem com_contas), dá para navegar.'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Avisos para a tela (janela abriu/fechou, contas mudaram) e para o Windows. */
interface Hooks {
  changed(): void
  notify(title: string, body: string): void
}

let hooks: Hooks = { changed: () => undefined, notify: () => undefined }

export function setHooks(next: Hooks): void {
  hooks = next
}

const changed = (): void => hooks.changed()

/** A situação do Chrome (o que está ligado no app fica em state.ts). */
export async function info(): Promise<Omit<WebBrowserInfo, 'modes'>> {
  const saved = await load()
  if (ownerWindowOpen()) watchWindow()
  return {
    browser: browserPath()?.name ?? null,
    running: ownerWindowOpen() ? 'visible' : withAccounts.chrome || without.chrome ? 'hidden' : null,
    accounts: saved.accounts,
    allowedSites: saved.allowedSites
  }
}

// ---------------------------------------------------------------------------
// Os dois Chromes dos agentes, sem janela.

interface Chrome {
  /** O contexto do perfil (com as contas); null = um contexto novo por conversa. */
  context: BrowserContext | null
  newContext(guard: NetGuard): Promise<BrowserContext>
  guard: NetGuard | null
  close(): Promise<void>
}

/** Um dos dois Chromes: aberto, abrindo ou fechado. */
interface Slot {
  chrome: Chrome | null
  opening: Promise<Chrome> | null
  closing: Promise<void> | null
  idleSince: number
}

const slot = (): Slot => ({ chrome: null, opening: null, closing: null, idleSince: 0 })
const withAccounts = slot()
const without = slot()

/** O que os dois têm em comum: sem porta, sem rede própria, sem extras do Chrome. */
const agentArgs = (dir: string, proxy: string): string[] => [
  `--user-data-dir=${dir}`,
  '--remote-debugging-pipe',
  '--headless=new',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-sync',
  '--disable-extensions',
  '--disable-quic',
  `--proxy-server=${proxy}`,
  // Sem isto o Chrome falaria direto com localhost, sem passar pela trava.
  '--proxy-bypass-list=<-loopback>',
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--force-webrtc-ip-handling-policy',
  // O Chrome não resolve nome nenhum: quem resolve e confere é a trava.
  '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
  `--window-size=${WINDOW.width},${WINDOW.height}`,
  'about:blank'
]

const contextOptions = { acceptDownloads: false, viewport: WINDOW } as const

/** Nega tudo o que uma página pode pedir (câmera, microfone, área de transferência...). */
async function lock(context: BrowserContext): Promise<void> {
  // "Só estas permissões, negue as outras", com a lista vazia: não depende de saber o nome de
  // cada uma. A lista por nome falhava calada quando o Chrome trocava um nome.
  await context.grantPermissions([])
}

/** O número do processo, para encerrar à força um Chrome que não feche. */
async function pidOf(cdp: CDPSession): Promise<number | null> {
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
  return processInfo.find((p) => p.type === 'browser')?.id ?? null
}

/**
 * Fecha do jeito certo, para o Chrome gravar os cookies no disco (encerrar cedo pode derrubar
 * uma conta do dono). Às vezes ele leva uns 10 segundos para sair; passou de 15, encerra.
 */
async function closeOrKill(close: () => Promise<unknown>, pid: number | null): Promise<void> {
  const closed = close().then(
    () => true,
    () => true
  )
  if (await Promise.race([closed, sleep(15_000).then(() => false)])) return
  try {
    if (pid) process.kill(pid)
  } catch {
    // Fechou nesse meio tempo.
  }
  await Promise.race([closed, sleep(2000)])
}

const locksFailed = (err: unknown): Error =>
  new Error(
    `O navegador não abriu porque os bloqueios de segurança dele não ligaram. Avise o dono. (${(err as Error).message?.split('\n')[0]})`
  )

async function openWithAccounts(): Promise<Chrome> {
  const found = browserPath()
  if (!found) throw new Error(NO_BROWSER)
  if (profileBusy()) throw new Error(WINDOW_OPEN)
  const dir = profileDir()
  await mkdir(dir, { recursive: true })
  // Um site pode ter deixado uma cópia guardada que abre sem passar pela rede (service
  // worker), e aí o filtro de endereços não vê. Sem a cópia, tudo passa por ele.
  await rm(join(dir, 'Default', 'Service Worker'), { recursive: true, force: true })
  const guard = await openGuard(async () => [])
  const { chromium } = await import('playwright-core')
  let context: BrowserContext
  try {
    context = await chromium.launchPersistentContext(dir, {
      executablePath: found.path,
      ignoreDefaultArgs: true,
      args: agentArgs(dir, guard.server),
      timeout: 30_000,
      ...contextOptions
    })
  } catch (err) {
    guard.close()
    if (profileBusy()) throw new Error(WINDOW_OPEN)
    throw new Error(`O Chrome não respondeu ao abrir. Tente de novo em instantes. (${(err as Error).message.split('\n')[0]})`)
  }
  let pid: number | null = null
  try {
    await lock(context)
    const browser = context.browser()
    if (!browser) throw new Error('Sem ligação com o Chrome.')
    const cdp = await browser.newBrowserCDPSession()
    pid = await pidOf(cdp)
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' })
    // No Chrome inteiro, e não por aba: pega redirecionamento, pop-up e quadro interno antes
    // de o pedido sair.
    cdp.on('Fetch.requestPaused', (event) => void filter(cdp, event))
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }]
    })
  } catch (err) {
    await context.close().catch(() => undefined)
    guard.close()
    throw locksFailed(err)
  }
  return {
    context,
    newContext: async () => context,
    guard,
    async close() {
      await Promise.race([saveAccounts(context).catch(() => undefined), sleep(3000)])
      await closeOrKill(() => context.close(), pid)
      guard.close()
      // Dá tempo de o processo soltar o perfil: a próxima abertura (ou a janela do dono) o usa.
      for (let tries = 0; tries < 20 && profileBusy(); tries++) await sleep(150)
    }
  }
}

const tempDir = (): string => join(app.getPath('userData'), 'browser-temp')

async function openWithout(): Promise<Chrome> {
  const found = browserPath()
  if (!found) throw new Error(NO_BROWSER)
  // Sobra de uma vez em que o app caiu com o navegador aberto.
  await rm(tempDir(), { recursive: true, force: true }).catch(() => undefined)
  const dir = join(tempDir(), String(Date.now()))
  await mkdir(dir, { recursive: true })
  const { chromium } = await import('playwright-core')
  // Porta 9: ninguém responde. Cada contexto tem o intermediário dele; fora deles, sem rede.
  const browser = await chromium
    .launch({
      executablePath: found.path,
      ignoreDefaultArgs: true,
      args: agentArgs(dir, 'http://127.0.0.1:9'),
      timeout: 30_000
    })
    .catch((err: Error) => {
      throw new Error(`O Chrome não respondeu ao abrir. Tente de novo em instantes. (${err.message.split('\n')[0]})`)
    })
  let pid: number | null = null
  try {
    const cdp = await browser.newBrowserCDPSession()
    pid = await pidOf(cdp)
    cdp.on('Fetch.requestPaused', (event) => void filterPublic(cdp, event))
    await cdp.send('Fetch.enable', {
      patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }]
    })
  } catch (err) {
    await browser.close().catch(() => undefined)
    throw locksFailed(err)
  }
  browser.once('disconnected', () => {
    void rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => undefined)
  })
  return {
    context: null,
    guard: null,
    async newContext(guard) {
      const context = await browser.newContext({
        ...contextOptions,
        proxy: { server: guard.server, bypass: '<-loopback>' }
      })
      try {
        await lock(context)
      } catch (err) {
        await context.close().catch(() => undefined)
        throw locksFailed(err)
      }
      return context
    },
    close: () => closeOrKill(() => browser.close(), pid)
  }
}

/** O Chrome pedido, aberto agora se preciso. Dois pedidos juntos abrem um só. */
async function ensure(which: Slot): Promise<Chrome> {
  if (which.closing) await which.closing
  if (which.chrome) return which.chrome
  which.opening ??= (which === withAccounts ? openWithAccounts() : openWithout())
    .then((chrome) => {
      which.chrome = chrome
      which.idleSince = Date.now()
      startIdleTimer()
      changed()
      return chrome
    })
    .finally(() => {
      which.opening = null
    })
  return which.opening
}

/** Fecha as abas e o Chrome. Quem chegar no meio espera terminar. */
async function shutdown(which: Slot): Promise<void> {
  if (which.opening) await which.opening.catch(() => undefined)
  if (which.closing) return which.closing
  const { chrome } = which
  if (!chrome) return
  which.chrome = null
  which.closing = (async () => {
    closeTabsWhere((tab) => (tab.access !== null) === (which === withAccounts), 'o navegador fechou')
    await chrome.close()
  })().finally(() => {
    which.closing = null
    changed()
  })
  return which.closing
}

/** O dono desligou o uso das contas: fecha as abas que as usam e o Chrome delas. */
export function closeAccounts(): Promise<void> {
  return shutdown(withAccounts)
}

/** Ao sair do app (ou desligar o conector): fecha os dois e a janela do dono. */
export async function shutdownAll(): Promise<void> {
  await Promise.all([shutdown(withAccounts), shutdown(without), closeWindow()])
}

/** Cookies que só existem com uma conta Google logada. */
const GOOGLE_SESSION = /^(SID|HSID|SSID|__Secure-1PSID|__Secure-3PSID)$/

/** Registro do site de um cookie (ex.: ".ads.google.com" → "google.com"). */
function siteOfCookie(domain: string): string {
  const parts = domain.replace(/^\./, '').split('.')
  const second = parts[parts.length - 2] ?? ''
  const country = (parts[parts.length - 1] ?? '').length === 2
  const take = country && ['com', 'net', 'org', 'gov', 'edu', 'co'].includes(second) ? 3 : 2
  return parts.slice(-take).join('.')
}

/**
 * Sites com sessão aberta: cookies seguros, que o JavaScript da página não lê
 * (httpOnly) e que duram mais de um dia, o jeito comum de guardar um login. É uma
 * estimativa: a tela mostra só o nome do site, nunca cookie nem valor.
 */
async function saveAccounts(context: BrowserContext): Promise<void> {
  const now = Date.now() / 1000
  const cookies = await context.cookies()
  const sites = new Set(
    cookies
      // Os sites de mentira não têm https, então o cookie deles não é "seguro".
      .filter((c) => (c.secure || (simulation && c.domain.endsWith('.teste'))) && c.httpOnly && c.expires > now + 86_400)
      // O Google grava cookies seguros até para quem só visitou a página (NID, AEC...):
      // nele, só os cookies da sessão da conta contam.
      .filter((c) => !/(^|\.)google\.[a-z.]+$/.test(c.domain) || GOOGLE_SESSION.test(c.name))
      .map((c) => siteOfCookie(c.domain))
  )
  const accounts = [...sites].sort().slice(0, 30)
  await update((current) => ({ ...current, accounts }))
}

// ---------------------------------------------------------------------------
// A janela do dono, para ele entrar nas contas: o Chrome comum, com o perfil do The Tree e
// sem controle nenhum. O app só sabe se ela está aberta.

/** Contas de mentira da instância de teste (web-sim.ts); null = o Google de verdade. */
let simulation: { start: string; args: string[] } | null = null
export function simulateAccounts(sites: { start: string; args: string[] }): void {
  simulation = sites
}

let ownerWindow: ChildProcess | null = null
let windowTimer: NodeJS.Timeout | null = null

/** O Chrome mantém este arquivo enquanto usa o perfil; o Windows o apaga até se ele cair. */
const profileBusy = (): boolean => existsSync(join(profileDir(), 'lockfile'))

const ownerWindowOpen = (): boolean =>
  profileBusy() && !withAccounts.chrome && !withAccounts.opening && !withAccounts.closing

/** Espera a janela fechar e confere em quais sites o dono ficou logado. */
function watchWindow(): void {
  if (windowTimer) return
  windowTimer = setInterval(() => {
    if (ownerWindowOpen()) return
    if (windowTimer) clearInterval(windowTimer)
    windowTimer = null
    ownerWindow = null
    changed()
    void refreshAccounts()
  }, 1500)
  windowTimer.unref()
}

/** Abre o perfil sem janela só para ver as contas. */
async function refreshAccounts(): Promise<void> {
  try {
    if (withAccounts.chrome?.context) await saveAccounts(withAccounts.chrome.context)
    else {
      await ensure(withAccounts)
      if (!accountsRoom()) await shutdown(withAccounts)
    }
  } catch {
    // O dono abriu a janela de novo: confere quando ela fechar.
  }
  changed()
}

/** Abre a janela do Chrome para o dono entrar nas contas. */
export async function openLogin(): Promise<void> {
  const found = browserPath()
  if (!found) throw new Error(NO_BROWSER)
  await shutdown(withAccounts)
  await mkdir(profileDir(), { recursive: true })
  // Com a janela já aberta, o Chrome abre uma aba nela e a traz para a frente.
  const again = ownerWindowOpen()
  const proc = spawn(
    found.path,
    [
      `--user-data-dir=${profileDir()}`,
      '--no-first-run',
      '--no-default-browser-check',
      // Sem isto o Chrome pode continuar sem janela depois de fechado, segurando o perfil.
      '--disable-background-mode',
      ...(simulation?.args ?? []),
      simulation?.start ?? 'https://accounts.google.com/'
    ],
    { stdio: 'ignore' }
  )
  proc.on('error', () => undefined)
  if (!again) ownerWindow = proc
  for (let tries = 0; tries < 50 && !profileBusy(); tries++) await sleep(200)
  if (!profileBusy()) throw new Error('O Chrome não abriu. Tente de novo em instantes.')
  watchWindow()
  changed()
}

/** Fecha a janela do dono como o X faria, para as contas ficarem salvas. */
async function closeWindow(): Promise<void> {
  const proc = ownerWindow
  if (!proc?.pid || proc.exitCode !== null) return
  spawn('taskkill', ['/pid', String(proc.pid)], { stdio: 'ignore', windowsHide: true }).on(
    'error',
    () => undefined
  )
  for (let tries = 0; tries < 25 && proc.exitCode === null; tries++) await sleep(200)
  if (proc.exitCode === null) proc.kill()
}

/** Sai de todas as contas: fecha o Chrome e apaga o perfil inteiro. */
export async function signOutAll(): Promise<void> {
  await Promise.all([shutdown(withAccounts), closeWindow()])
  try {
    // Logo depois de fechar, o Chrome às vezes ainda segura algum arquivo do perfil.
    await rm(profileDir(), { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 })
  } catch {
    throw new Error(
      'Não foi possível apagar as contas: o Chrome do The Tree ainda está aberto. Feche a janela dele e tente de novo.'
    )
  }
  await update((current) => ({ ...current, accounts: [] }))
  changed()
}

// ---------------------------------------------------------------------------
// Abas dos agentes.

/** Um endereço que o filtro não deixou carregar na aba. */
interface Stopped {
  url: string
  /** Um formulário enviado: abrir o endereço de novo não o reenviaria. */
  post?: true
  /** 'login' = tela de login; 'site' = fora dos sites permitidos; 'ask' = falta o dono aprovar. */
  why: 'login' | 'site' | 'ask'
}

interface Tab {
  id: string
  /** Conversa (ou passo de automação) que abriu a aba: só ela pode usar. */
  owner: string
  /** Com as contas: quem decide o que pode. null = sem as contas. */
  access: Access | null
  /** Sem as contas: quem decide cada site. null = o teste do conector. */
  gate: Gate | null
  room: Room
  page: Page
  /** O quadro principal, para o filtro saber de qual aba é cada navegação. */
  frameId: string
  lastUsed: number
  /** Endereço sendo aberto; ausente = já abriu. */
  opening?: string
  /** Último site que não era tela de login (para dizer onde o dono precisa entrar). */
  site: string
  /** Pop-ups fechados desde a última resposta. */
  popups: string[]
  /** Navegações da aba que não carregaram. */
  stopped: Stopped[]
  /** Quadros internos e pop-ups que não carregaram. */
  inner: string[]
  /** Pedidos da página que a trava de rede recusou. */
  refused: string[]
}

/** Onde as abas de uma conversa vivem: o contexto dela, ou a vez dela nas contas. */
interface Room {
  owner: string
  access: Access | null
  /** Aberta para um site em teste neste computador: só ela alcança as portas liberadas. */
  local: boolean
  /** Abas sendo abertas agora: a sala não some no meio. */
  busy: number
  context: Promise<BrowserContext>
  guard: Promise<NetGuard>
  dispose(): void
}

const tabs = new Map<string, Tab>()
const rooms = new Set<Room>()
let tabCounter = 0
let idleTimer: NodeJS.Timeout | null = null

const accountsRoom = (): Room | undefined => [...rooms].find((room) => room.access)

/** De quem é a vez nas contas agora, se não for deste. */
export function accountsTakenFrom(owner: string): string | null {
  const taken = accountsRoom()
  return taken && taken.owner !== owner ? taken.owner : null
}

/** Nas contas só cabe um agente por vez. */
function refuseIfTaken(owner: string): void {
  const taken = accountsRoom()
  if (taken && taken.owner !== owner) {
    throw new Error(
      'Outro agente está usando as contas do dono agora, e só um pode por vez. Espere alguns minutos e tente de novo (parado por 10 minutos, ele perde a vez).'
    )
  }
}

/**
 * A sala está num site em teste agora? Fora disso as portas liberadas fecham: uma página pública
 * aberta pelo mesmo agente não manda pedidos ao site que o dono está desenvolvendo.
 */
const atHome = (room: Room): boolean =>
  room.local &&
  [...tabs.values()].some((tab) => tab.room === room && isLocal(tab.opening ?? tab.page.url()))

/** A sala da conversa. */
function enter(
  owner: string,
  access: Access | null,
  local: boolean,
  localPorts: () => Promise<number[]>
): Room {
  if (access) refuseIfTaken(owner)
  const mine = [...rooms].find(
    (r) => r.owner === owner && (r.access !== null) === (access !== null) && r.local === local
  )
  if (mine) return mine
  const chrome = ensure(access ? withAccounts : without)
  const guard = access
    ? chrome.then((c) => c.guard as NetGuard)
    : chrome.then(() => openGuard(async () => (atHome(room) ? await localPorts() : [])))
  const context = Promise.all([chrome, guard]).then(([c, g]) => c.newContext(g))
  context.catch(() => undefined)
  const room: Room = {
    owner,
    access,
    local,
    busy: 0,
    context,
    guard,
    dispose() {
      // Sem as contas, some tudo o que a conversa deixou no navegador.
      if (access) return
      void context.then((c) => c.close()).catch(() => undefined)
      void guard.then((g) => g.close()).catch(() => undefined)
    }
  }
  rooms.add(room)
  return room
}

/** Sala sem abas acabou: libera as contas ou apaga o contexto. */
function sweep(): void {
  for (const room of rooms) {
    if (room.busy > 0 || [...tabs.values()].some((tab) => tab.room === room)) continue
    rooms.delete(room)
    ;(room.access ? withAccounts : without).idleSince = Date.now()
    room.dispose()
  }
}

function startIdleTimer(): void {
  if (idleTimer) return
  idleTimer = setInterval(() => {
    const now = Date.now()
    closeTabsWhere((tab) => now - tab.lastUsed > TAB_IDLE_MS, 'ficou 10 minutos parada')
    for (const which of [withAccounts, without]) {
      const used = [...rooms].some((r) => (r.access !== null) === (which === withAccounts))
      if (used) which.idleSince = now
      else if (which.chrome && now - which.idleSince > BROWSER_IDLE_MS) void shutdown(which)
    }
    if (!withAccounts.chrome && !without.chrome && idleTimer) {
      clearInterval(idleTimer)
      idleTimer = null
    }
  }, 30_000)
  idleTimer.unref()
}

/** Por que cada aba fechou, para a resposta ao agente que tentar usá-la depois. */
const closedReason = new Map<string, string>()

function closeTabsWhere(match: (tab: Tab) => boolean, reason: string): void {
  for (const tab of [...tabs.values()]) {
    if (!match(tab)) continue
    tabs.delete(tab.id)
    closedReason.set(tab.id, reason)
    void tab.page.close().catch(() => undefined)
  }
  sweep()
}

/** A conversa (ou o passo da automação) terminou: as abas dela fecham. */
export function closeTabsOf(owner: string): void {
  closeTabsWhere((tab) => tab.owner === owner, 'a conversa terminou')
}

function tabOf(owner: string, id: unknown): Tab {
  const tab = typeof id === 'string' ? tabs.get(id) : undefined
  if (!tab || tab.owner !== owner) {
    const reason = typeof id === 'string' ? closedReason.get(id) : undefined
    throw new Error(
      reason
        ? `A aba ${String(id)} foi fechada (${reason}). Abra de novo com web_open.`
        : `Aba ${String(id)} não encontrada. Use o tab_id devolvido por web_open.`
    )
  }
  tab.lastUsed = Date.now()
  return tab
}

/** A aba usa as contas do dono? (Quem chama confere se o projeto ainda deixa.) */
export function usesAccounts(owner: string, id: unknown): boolean {
  return tabOf(owner, id).access !== null
}

/** Páginas de login conhecidas e caminhos típicos de "entrar". */
const LOGIN_HOSTS =
  /^(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|account\.live\.com|appleid\.apple\.com|signin\.aws\.amazon\.com|login\.yahoo\.com|auth\.[\w.-]+|login\.[\w.-]+|signin\.[\w.-]+|sso\.[\w.-]+)$/i
const LOGIN_PATHS =
  /\/(login|log-in|signin|sign-in|sign_in|entrar|auth\/login|session\/new)(\/|$|\?)/i

function isLoginUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return LOGIN_HOSTS.test(url.hostname) || LOGIN_PATHS.test(url.pathname)
  } catch {
    return false
  }
}

function hostOf(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** Endereço exato, com a porta se não for a comum: "ads.google.com". Vazio = sem endereço. */
export function exactHost(raw: string): string {
  try {
    const url = new URL(raw)
    return (url.host || (url.origin === 'null' ? '' : new URL(url.origin).host)).toLowerCase()
  } catch {
    return ''
  }
}

type PausedEvent = {
  requestId: string
  frameId: string
  request: { url: string; method: string }
}

/** Pode carregar com as contas? null = pode. Um ponto só para clique, redirecionamento e pop-up. */
async function whyNot(access: Access | undefined | null, url: string): Promise<Stopped['why'] | null> {
  const host = exactHost(url)
  if (!access || !host) return 'ask'
  // Antes da lista do dono: um endereço "com cara de login" não é saída para fora dela.
  if (isLoginUrl(url)) return 'login'
  if (!siteAllowed(new URL(url).hostname, (await load()).allowedSites)) return 'site'
  return (await access.mayRead(host)) ? null : 'ask'
}

/** Decide cada página que o Chrome das contas vai carregar, antes de o pedido sair. */
async function filter(cdp: CDPSession, event: PausedEvent): Promise<void> {
  const { requestId, frameId, request } = event
  const why = await whyNot(accountsRoom()?.access, request.url).catch(() => 'ask' as const)
  if (why === null) {
    await cdp.send('Fetch.continueRequest', { requestId }).catch(() => undefined)
    return
  }
  const mine = [...tabs.values()].filter((tab) => tab.access)
  const tab = mine.find((t) => t.frameId === frameId)
  if (tab) tab.stopped.push({ url: request.url, why })
  else {
    // Quadro interno ou pop-up: conta na aba usada por último.
    const last = mine.sort((a, b) => b.lastUsed - a.lastUsed)[0]
    if (last && last.inner.length < 10) last.inner.push(exactHost(request.url))
  }
  // 'Aborted' cancela a navegação e a página de antes continua na aba.
  await cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(() => undefined)
}

/**
 * O mesmo no Chrome sem as contas (S29): a página de cada aba, e cada janela que ela tente abrir, só
 * carrega de um site que pode. Quadros internos fazem parte da página, e passam.
 */
async function filterPublic(cdp: CDPSession, event: PausedEvent): Promise<void> {
  const { requestId, frameId, request } = event
  const host = exactHost(request.url)
  const open = [...tabs.values()].filter((t) => !t.access)
  const allows = async (tab: Tab): Promise<boolean> =>
    !tab.gate || (host !== '' && (await tab.gate.mayRead(host).catch(() => false)))
  const refuse = async (): Promise<void> =>
    void (await cdp.send('Fetch.failRequest', { requestId, errorReason: 'Aborted' }).catch(() => undefined))
  const tab = open.find((t) => t.frameId === frameId)
  if (tab) {
    if (!(await allows(tab))) {
      tab.stopped.push({ url: request.url, why: 'ask', ...(request.method !== 'GET' && { post: true }) })
      return refuse()
    }
  } else {
    // O quadro principal de uma janela tem o mesmo número dela; um quadro interno não é janela.
    const { targetInfo } = await cdp
      .send('Target.getTargetInfo', { targetId: frameId })
      .catch(() => ({ targetInfo: undefined }))
    if (targetInfo?.type === 'page') {
      const opener = open.find((t) => t.frameId === targetInfo.openerId)
      for (const from of opener ? [opener] : open) {
        if (await allows(from)) continue
        if (from.popups.length < 10) from.popups.push(request.url)
        return refuse()
      }
    }
  }
  await cdp.send('Fetch.continueRequest', { requestId }).catch(() => undefined)
}

const loginNoticeAt = new Map<string, number>()

/** Resposta de quem caiu numa tela de login. Só o nome do site: nada da tela. */
function needsLogin(tab: Tab, url: string) {
  const site = tab.site || hostOf(url)
  if (!tab.access) {
    return {
      tab_id: tab.id,
      precisa_login: `precisa_login: ${site} pede uma conta, e esta aba está sem as contas do dono. Se o pedido dele precisa da conta, abra com web_open e com_contas: true. Não tente entrar.`
    }
  }
  const last = loginNoticeAt.get(site) ?? 0
  // No máximo um aviso do Windows por minuto por site.
  if (Date.now() - last > 60_000) {
    loginNoticeAt.set(site, Date.now())
    hooks.notify(
      'Um agente precisa que você entre numa conta',
      `Entre na sua conta de ${site} em Conectores, Navegador. Depois mande "continuar".`
    )
  }
  return {
    tab_id: tab.id,
    precisa_login: `precisa_login: peça ao dono para entrar em ${site} em Conectores → Navegador, e pare. Não tente entrar na conta.`
  }
}

/**
 * Roda na página: dá uma referência curta (e1, e2...) a cada elemento clicável ou campo
 * visível e devolve a lista com o texto visível. Campo de senha aparece só como
 * "senha: true", nunca com o valor.
 */
const SNAPSHOT = `(() => {
  const MAX = ${MAX_ELEMENTS}
  let n = window.__treeRefCount || 0
  const clip = (s, max) => { s = (s || '').replace(/\\s+/g, ' ').trim(); return s.length > max ? s.slice(0, max) + '…' : s }
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    const s = getComputedStyle(el)
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0
  }
  const isPassword = (el) => el.tagName === 'INPUT' &&
    ((el.getAttribute('type') || '').toLowerCase() === 'password' || /password/i.test(el.getAttribute('autocomplete') || ''))
  const labelOf = (el) => {
    const by = el.getAttribute('aria-labelledby')
    const labelled = by ? by.split(/\\s+/).map((id) => document.getElementById(id)?.innerText || '').join(' ') : ''
    const own = el.labels && el.labels.length ? [...el.labels].map((l) => l.innerText).join(' ') : ''
    return el.getAttribute('aria-label') || labelled || own || el.getAttribute('placeholder') ||
      el.getAttribute('title') || el.getAttribute('alt') || (isPassword(el) ? '' : el.innerText) ||
      (el.tagName === 'INPUT' && ['button', 'submit', 'reset'].includes(el.type) ? el.value : '') ||
      el.getAttribute('name') || ''
  }
  const kindOf = (el) => {
    const tag = el.tagName.toLowerCase(); const type = (el.getAttribute('type') || '').toLowerCase()
    const role = el.getAttribute('role')
    if (role) return role
    if (tag === 'a') return 'link'
    if (tag === 'select') return 'lista'
    if (tag === 'textarea') return 'campo'
    if (tag === 'input') return ['button', 'submit', 'reset', 'image'].includes(type) ? 'botão' : ['checkbox', 'radio'].includes(type) ? type : 'campo'
    if (el.isContentEditable) return 'campo'
    return 'botão'
  }
  const selector = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],' +
    '[role=checkbox],[role=radio],[role=switch],[role=tab],[role=menuitem],[role=option],[role=combobox],' +
    '[role=textbox],[role=searchbox],[contenteditable=""],[contenteditable=true],[onclick]'
  const elements = []
  for (const el of document.querySelectorAll(selector)) {
    if (elements.length >= MAX) break
    if (!visible(el)) continue
    let ref = el.getAttribute('data-tree-ref')
    if (!ref) { ref = 'e' + (++n); el.setAttribute('data-tree-ref', ref) }
    const item = { ref, tipo: kindOf(el), nome: clip(labelOf(el), 100) }
    const tag = el.tagName
    if (isPassword(el)) item.senha = true
    else if (tag === 'INPUT' && ['checkbox', 'radio'].includes(el.type)) item.marcado = el.checked
    else if ((tag === 'INPUT' && !['button', 'submit', 'reset', 'image', 'file'].includes(el.type)) || tag === 'TEXTAREA') item.valor = clip(el.value, 200)
    if (tag === 'SELECT') {
      item.valor = clip(el.selectedOptions[0]?.text, 100)
      item.opcoes = [...el.options].slice(0, 30).map((o) => clip(o.text, 60))
    }
    if (tag === 'A') item.endereco = clip(el.href, 200)
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') item.desativado = true
    const r = el.getBoundingClientRect()
    if (r.bottom < 0 || r.top > innerHeight) item.fora_da_tela = true
    elements.push(item)
  }
  window.__treeRefCount = n
  const text = (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n')
  return {
    title: document.title,
    url: location.href,
    text,
    elements,
    // Tela de login: senha visível marcada como senha atual, ou uma única senha com um campo de
    // usuário, no mesmo formulário ou soltos na página (comum em site feito em React). "Trocar
    // senha" num painel logado ("nova senha", ou várias senhas juntas) não conta.
    login_form: [...document.querySelectorAll('input')].some((el) => {
      if (!isPassword(el) || !visible(el) || /new-password/i.test(el.autocomplete)) return false
      if (/current-password/i.test(el.autocomplete)) return true
      const group = el.form ? el.form.elements : document.querySelectorAll('input')
      const fields = [...group].filter((o) => o.tagName === 'INPUT' && visible(o))
      if (fields.filter(isPassword).length !== 1) return false
      return fields.some((o) => o !== el && /^(text|email|tel)?$/i.test(o.getAttribute('type') || ''))
    }),
    scroll: { y: Math.round(scrollY), page_height: document.documentElement.scrollHeight, window_height: innerHeight }
  }
})()`

interface Snapshot {
  title: string
  url: string
  text: string
  elements: Record<string, unknown>[]
  login_form: boolean
  scroll: Record<string, number>
}

/** Espera a página assentar depois de abrir ou de uma ação. */
async function settle(page: Page): Promise<void> {
  await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => undefined)
  await page.waitForTimeout(1200)
}

async function snapshot(tab: Tab): Promise<Snapshot> {
  try {
    return (await tab.page.evaluate(SNAPSHOT)) as Snapshot
  } catch {
    // A página trocou no meio da leitura: espera e tenta de novo.
    await settle(tab.page)
    return (await tab.page.evaluate(SNAPSHOT)) as Snapshot
  }
}

/**
 * A conferência de todas as ferramentas, antes de agir e antes de responder: o endereço em
 * que a aba está ainda pode, e não é tela de login. Devolve o retrato, ou a resposta pronta.
 */
async function watch(
  tab: Tab
): Promise<{ snap: Snapshot; stop?: undefined } | { stop: ReturnType<typeof needsLogin> }> {
  const snap = await snapshot(tab)
  const host = exactHost(snap.url)
  if (tab.access && host && !(await tab.access.mayRead(host))) {
    // O filtro já impede; é a segunda tranca, e vale para o que o dono desligou no meio.
    await tab.page.goto('about:blank').catch(() => undefined)
    throw new Error(`O endereço ${host} não está liberado para usar as contas do dono. A aba foi esvaziada.`)
  }
  if (tab.gate && host && !(await tab.gate.mayRead(host))) {
    await tab.page.goto('about:blank').catch(() => undefined)
    throw new Error(`O sim do dono para ${host} acabou, e a aba foi esvaziada. Abra de novo com web_open, que pede a ele.`)
  }
  if (isLoginUrl(snap.url) || snap.login_form) return { stop: needsLogin(tab, snap.url) }
  return { snap }
}

/** O endereço é da rede interna (o dono vê uma linha sobre isso na conversa). */
export class InternalAddress extends Error {}

const LOCAL_NETWORK =
  'é um endereço deste computador ou da rede interna, e o navegador não vai lá. A exceção é localhost numa porta que o dono libera em Configurações do projeto, em Ferramentas, e só sem as contas.'

/** Retrato da aba para o agente (ou "precisa_login", se caiu numa tela de login). */
async function portrait(tab: Tab) {
  const stopped = tab.stopped.splice(0)
  const login = stopped.find((s) => s.why === 'login')
  if (login) return needsLogin(tab, login.url)
  const seen = await watch(tab)
  if (seen.stop) return seen.stop
  const { snap } = seen
  tab.site = hostOf(snap.url) || tab.site
  const extras: Record<string, unknown> = {}
  if (tab.popups.length) extras.popups_bloqueados = tab.popups.splice(0)
  const toAsk = stopped.filter((s) => s.why === 'ask').map((s) => s.url)
  const outside = stopped.filter((s) => s.why === 'site').map((s) => s.url)
  if (toAsk.length) {
    extras.nao_abriu = toAsk
    extras.aviso = !tab.access
      ? 'O dono ainda não aprovou estes sites, e a página não saiu do lugar. Se precisar deles, use web_open, que pede a ele.'
      : 'O dono ainda não aprovou estes endereços com as contas, e a página não saiu do lugar. Se precisar deles, use web_open com com_contas: true, que pede a ele.'
  }
  if (outside.length) {
    extras.fora_dos_sites_permitidos = outside
    extras.aviso_sites =
      'Estes endereços estão fora dos sites permitidos com as contas e não abriram. Para liberar, o dono adiciona o site em Conectores → Navegador.'
  }
  if (tab.inner.length) extras.quadros_que_nao_abriram = [...new Set(tab.inner.splice(0))]
  const refused = [...new Set([...tab.refused.splice(0), ...(await tab.room.guard).takeRefused()])]
  if (refused.length) extras.recusado = `${refused.join(', ')}: ${LOCAL_NETWORK}`
  return {
    tab_id: tab.id,
    com_contas: tab.access !== null,
    title: snap.title,
    url: snap.url,
    text: snap.text.slice(0, MAX_TEXT),
    ...(snap.text.length > MAX_TEXT ? { text_truncated: true } : {}),
    elements: snap.elements,
    scroll: snap.scroll,
    ...extras
  }
}

const isLocal = (url: string): boolean => {
  const at = URL.parse(url)
  return at !== null && LOOPBACK.test(at.hostname.replace(/^\[|\]$/g, ''))
}

function normalizeUrl(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) throw new Error('Informe o endereço em "url".')
  const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('O navegador só abre endereços http e https.')
  }
  return url.toString()
}

/** Prepara uma aba nova: agente sem "Headless" e bloqueios. */
async function preparePage(tab: Tab): Promise<void> {
  const { page } = tab
  page.setDefaultTimeout(ACTION_TIMEOUT_MS)
  const cdp = await page.context().newCDPSession(page)
  tab.frameId = (await cdp.send('Page.getFrameTree')).frameTree.frame.id
  // Cópia guardada de site (service worker) abre página sem passar pelo filtro: não usa.
  await cdp.send('Network.enable')
  await cdp.send('Network.setBypassServiceWorker', { bypass: true })
  // Sem janela o Chrome se apresenta como "HeadlessChrome"; alguns sites bloqueiam.
  try {
    const ua = (await page.evaluate('navigator.userAgent')) as string
    const brands = (await page.evaluate(
      'navigator.userAgentData ? navigator.userAgentData.getHighEntropyValues(["fullVersionList","platformVersion"]) : null'
    )) as {
      brands?: { brand: string; version: string }[]
      fullVersionList?: { brand: string; version: string }[]
      platformVersion?: string
    } | null
    const fix = (list?: { brand: string; version: string }[]) =>
      (list ?? []).map((b) => ({
        ...b,
        brand: b.brand.replace('HeadlessChrome', 'Google Chrome')
      }))
    await cdp.send('Emulation.setUserAgentOverride', {
      userAgent: ua.replace('HeadlessChrome', 'Chrome'),
      ...(brands
        ? {
            userAgentMetadata: {
              brands: fix(brands.brands),
              fullVersionList: fix(brands.fullVersionList),
              platform: 'Windows',
              platformVersion: brands.platformVersion ?? '',
              architecture: 'x86',
              model: '',
              mobile: false,
              bitness: '64'
            }
          }
        : {})
    })
  } catch {
    // Sem o ajuste a aba ainda funciona.
  }
  // Pop-ups: fecha e conta ao agente o endereço (ele pode abrir com web_open).
  page.on('popup', (popup) => {
    if (popup.url().startsWith('http')) tab.popups.push(popup.url())
    void popup.close().catch(() => undefined)
  })
  // Alertas e confirmações travariam a página esperando um clique.
  page.on('dialog', (dialog) => void dialog.dismiss().catch(() => undefined))
}

export interface OpenOptions {
  /** Com as contas do dono: quem decide. null = sem as contas. */
  access: Access | null
  /** Sem as contas: quem decide cada site. Ausente = só o teste do conector. */
  gate?: Gate
  /** Portas de localhost liberadas no projeto (só vale sem as contas). */
  localPorts: () => Promise<number[]>
  signal: AbortSignal
}

/** Confere (e pede ao dono) antes de abrir um endereço com as contas. */
async function approve(
  access: Access,
  url: string,
  signal: AbortSignal,
  from?: string
): Promise<'login' | null> {
  if (isLoginUrl(url)) return 'login'
  const { allowedSites } = await load()
  if (!siteAllowed(new URL(url).hostname, allowedSites)) {
    throw new Error(
      `O site ${hostOf(url)} não está entre os sites permitidos com as contas (${allowedSites.join(', ')}). Para liberar, o dono adiciona o site em Conectores → Navegador.`
    )
  }
  await access.require(exactHost(url), 'read', reason(url, from), signal)
  return null
}

const reason = (url: string, from?: string): string =>
  `${from ? `${exactHost(from)} levou a este endereço.\n\n` : ''}Abrir ${url}`

/**
 * Sem as contas: a página levou a outro site, que não carregou. Pergunta ao dono e segue de lá. Um
 * formulário não segue: o endereço aberto de novo não levaria o que foi escrito nele.
 */
async function follow(tab: Tab, signal: AbortSignal): Promise<void> {
  for (let hop = 0; tab.gate && hop < MAX_HOPS; hop++) {
    const next = tab.stopped.at(-1)
    if (!next || next.why !== 'ask' || next.post) return
    tab.stopped = []
    const from = tab.page.url().startsWith('http') ? tab.page.url() : tab.opening
    await tab.gate.require(exactHost(next.url), reason(next.url, from), signal)
    if (!tabs.has(tab.id)) throw new Error('A aba foi fechada enquanto o dono respondia.')
    tab.lastUsed = Date.now()
    tab.opening = next.url
    await visit(tab, next.url)
  }
}

export async function openTab(owner: string, rawUrl: unknown, options: OpenOptions) {
  const { access, localPorts, signal } = options
  const gate = access ? null : (options.gate ?? null)
  let url = normalizeUrl(rawUrl)
  const mine = [...tabs.values()].filter((t) => t.owner === owner)
  if (mine.length >= MAX_TABS) {
    throw new Error(
      `Já há ${MAX_TABS} abas abertas nesta conversa (${mine.map((t) => t.id).join(', ')}). Feche uma com web_close ou use uma delas.`
    )
  }
  // Antes do cartão: não adianta o dono aprovar o que não vai abrir.
  if (access) {
    if (ownerWindowOpen()) throw new Error(WINDOW_OPEN)
    refuseIfTaken(owner)
  }
  const login = access ? await approve(access, url, signal) : null
  await gate?.require(exactHost(url), reason(url), signal)

  const room = enter(owner, access, !access && isLocal(url), localPorts)
  room.busy++
  let tab: Tab | null = null
  try {
    const page = await (await room.context).newPage()
    const created: Tab = {
      id: `aba-${++tabCounter}`,
      owner,
      access,
      gate,
      room,
      page,
      frameId: '',
      lastUsed: Date.now(),
      opening: url,
      site: hostOf(url),
      popups: [],
      stopped: login ? [{ url, why: 'login' }] : [],
      inner: [],
      refused: []
    }
    tab = created
    tabs.set(created.id, created)
    page.once('close', () => {
      if (tabs.get(created.id) !== created) return
      tabs.delete(created.id)
      closedReason.set(created.id, 'o navegador fechou a aba')
      sweep()
    })
    await preparePage(created)
    for (let hop = 0; !login && hop <= MAX_HOPS; hop++) {
      await visit(created, url)
      // O site mandou para outro endereço, que ainda não foi aprovado: pergunta e segue de lá.
      const next = access && created.stopped.at(-1)
      if (!access || !next || next.why !== 'ask' || hop === MAX_HOPS) break
      created.stopped = []
      await approve(access, next.url, signal, url)
      created.lastUsed = Date.now()
      url = next.url
    }
    await follow(created, signal)
    created.opening = undefined
    return await portrait(created)
  } catch (err) {
    if (tab) closeTabsWhere((t) => t === tab, 'deu erro ao abrir')
    throw err
  } finally {
    room.busy--
    sweep()
  }
}

async function visit(tab: Tab, url: string): Promise<void> {
  try {
    await tab.page.goto(url, { waitUntil: 'domcontentloaded', timeout: LOAD_TIMEOUT_MS })
  } catch (err) {
    const message = (err as Error).message ?? String(err)
    if (tab.stopped.length === 0 && !/ERR_ABORTED|Timeout/i.test(message)) {
      const refused = (await tab.room.guard).takeRefused()
      if (refused.length) throw new InternalAddress(`O site não abriu: ${refused.join(', ')} ${LOCAL_NETWORK}`)
      const code = message.match(/ERR_[A-Z_]+/)?.[0]
      throw new Error(code ? `O site não abriu (${code}).` : `O site não abriu: ${message}`)
    }
  }
  await settle(tab.page)
  const refused = (await tab.room.guard).takeRefused()
  const here = new URL(tab.page.url().startsWith('http') ? tab.page.url() : url)
  const port = here.port || (here.protocol === 'https:' ? '443' : '80')
  if (refused.includes(`${here.hostname.replace(/^\[|\]$/g, '')}:${port}`)) {
    throw new InternalAddress(`O site não abriu: ${here.host} ${LOCAL_NETWORK}`)
  }
  tab.refused.push(...refused)
}

function locate(tab: Tab, ref: unknown) {
  if (typeof ref !== 'string' || !/^e\d+$/.test(ref)) {
    throw new Error('Informe "ref", a referência de um elemento do retrato (ex.: "e12").')
  }
  return tab.page.locator(`[data-tree-ref="${ref}"]`).first()
}

async function mustExist(tab: Tab, ref: string): Promise<void> {
  if ((await locate(tab, ref).count()) === 0) {
    throw new Error(
      `O elemento ${ref} não existe mais nesta página (ela mudou). Use web_read para um retrato novo.`
    )
  }
}

/** O que o elemento é e diz: se mudou com o cartão aberto, o sim do dono foi para outra coisa. */
const faceOf = (snap: Snapshot, ref: string): string => {
  const it = snap.elements.find((e) => e.ref === ref)
  return JSON.stringify([it?.tipo, it?.nome, it?.endereco])
}

/** O nome do elemento, para o dono saber no cartão o que vai ser feito. */
const nameOf = (snap: Snapshot, ref: string): string =>
  String(snap.elements.find((e) => e.ref === ref)?.nome || ref)

/**
 * O caminho de tudo que mexe na página: confere a tela, pede ao dono se for com as contas e
 * confere de novo, porque ele pode ter demorado e a página pode ser outra.
 */
async function act(
  owner: string,
  id: unknown,
  ref: unknown,
  what: (name: string) => string,
  signal: AbortSignal,
  run: (tab: Tab) => Promise<void>
) {
  const tab = tabOf(owner, id)
  const before = await watch(tab)
  if (before.stop) return before.stop
  await mustExist(tab, String(ref))
  if (tab.access) {
    const host = exactHost(before.snap.url)
    await tab.access.require(host, 'act', what(nameOf(before.snap, String(ref))), signal)
    tabOf(owner, id)
    const after = await watch(tab)
    if (after.stop) return after.stop
    if (exactHost(after.snap.url) !== host) {
      throw new Error('A página mudou de endereço enquanto o dono respondia. Use web_read e tente de novo.')
    }
    await mustExist(tab, String(ref))
    if (faceOf(after.snap, String(ref)) !== faceOf(before.snap, String(ref))) {
      throw new Error('O elemento mudou enquanto o dono respondia, e nada foi feito. Use web_read e tente de novo.')
    }
  }
  await run(tab)
  await settle(tab.page)
  await follow(tab, signal).finally(() => (tab.opening = undefined))
  return portrait(tab)
}

export function click(owner: string, id: unknown, ref: unknown, signal: AbortSignal) {
  return act(owner, id, ref, (name) => `Clicar em "${name}"`, signal, (tab) =>
    locate(tab, ref).click({ timeout: ACTION_TIMEOUT_MS })
  )
}

export async function type(
  owner: string,
  id: unknown,
  ref: unknown,
  text: unknown,
  submit: boolean,
  signal: AbortSignal
) {
  if (typeof text !== 'string') throw new Error('Informe o texto em "text".')
  const what = (name: string): string =>
    `Escrever em "${name}"${submit ? ' e apertar Enter' : ''}:\n${text}`
  return act(owner, id, ref, what, signal, async (tab) => {
    const target = locate(tab, ref)
    const kind = (await target.getAttribute('type'))?.toLowerCase() ?? ''
    const autocomplete = (await target.getAttribute('autocomplete')) ?? ''
    if (kind === 'password' || /password/i.test(autocomplete)) {
      throw new Error(
        'Recusado: este é um campo de senha. Os agentes nunca digitam senhas; quem entra na conta é o dono, em Conectores → Navegador.'
      )
    }
    await target.fill(text, { timeout: ACTION_TIMEOUT_MS })
    if (submit) await target.press('Enter')
  })
}

export async function select(
  owner: string,
  id: unknown,
  ref: unknown,
  option: unknown,
  signal: AbortSignal
) {
  if (typeof option !== 'string' || !option.trim()) {
    throw new Error('Informe em "option" o texto da opção a escolher.')
  }
  const wanted = option.trim()
  return act(owner, id, ref, (name) => `Escolher "${wanted}" em "${name}"`, signal, async (tab) => {
    const target = locate(tab, ref)
    try {
      await target.selectOption({ label: wanted }, { timeout: ACTION_TIMEOUT_MS })
    } catch {
      await target.selectOption(wanted, { timeout: ACTION_TIMEOUT_MS })
    }
  })
}

export async function scroll(owner: string, id: unknown, direction: unknown, ref: unknown) {
  const tab = tabOf(owner, id)
  const seen = await watch(tab)
  if (seen.stop) return seen.stop
  if (typeof ref === 'string' && ref) {
    await mustExist(tab, ref)
    await locate(tab, ref).scrollIntoViewIfNeeded()
  } else {
    // A roda do mouse no meio da tela rola também painéis internos (comum em painéis de controle).
    await tab.page.mouse.move(WINDOW.width / 2, WINDOW.height / 2)
    await tab.page.mouse.wheel(0, direction === 'up' ? -700 : 700)
  }
  await tab.page.waitForTimeout(800)
  return portrait(tab)
}

export async function back(owner: string, id: unknown) {
  const tab = tabOf(owner, id)
  const response = await tab.page
    .goBack({ waitUntil: 'domcontentloaded', timeout: LOAD_TIMEOUT_MS })
    .catch(() => null)
  if (!response && tab.page.url() === 'about:blank') throw new Error('Não há página anterior.')
  await settle(tab.page)
  return portrait(tab)
}

export async function read(owner: string, id: unknown) {
  return portrait(tabOf(owner, id))
}

export async function screenshot(owner: string, id: unknown, fullPage: boolean) {
  const tab = tabOf(owner, id)
  const before = await watch(tab)
  if (before.stop) return before.stop
  const image = await tab.page.screenshot({
    type: 'jpeg',
    quality: 70,
    fullPage,
    timeout: 30_000
  })
  // A página pode ter virado uma tela de login no meio: aí o print não sai daqui.
  const after = await watch(tab)
  if (after.stop) return after.stop
  return { image: image.toString('base64'), title: after.snap.title, url: after.snap.url }
}

export function close(owner: string, id: unknown): string {
  const tab = tabOf(owner, id)
  closeTabsWhere((t) => t === tab, 'fechada com web_close')
  return `Aba ${tab.id} fechada.`
}

/** Teste do conector: abre uma página simples, sem as contas, e lê o título. */
export async function test(): Promise<string> {
  const owner = `teste-${Date.now()}`
  try {
    const page = await openTab(owner, 'https://example.com', {
      access: null,
      localPorts: async () => [],
      signal: new AbortController().signal
    })
    const title = 'title' in page ? page.title : ''
    return `O navegador funciona: abriu example.com no ${browserPath()?.name ?? 'Chrome'} e leu o título "${title}".`
  } finally {
    closeTabsOf(owner)
  }
}
