// "Navegador com login": o Chrome do Windows com um perfil só do The Tree, onde o dono
// entra nas contas dele (Search Console, Google Ads...) e os agentes usam essas contas
// já logadas.
//
// Por que o Chrome de verdade e não o navegador do Electron: o Google recusa login em
// navegador embutido ("Este navegador ou app pode não ser seguro"). No teste de
// viabilidade (30/11/2026) o login com verificação em duas etapas passou no Chrome e
// falhou no Electron; e a sessão continuou valendo ao fechar e reabrir.
//
// Regras que não mudam:
// - A senha nunca passa pela IA: quem entra nas contas é o dono, na janela do Chrome.
//   Os agentes não digitam em campos de senha, o retrato da página nunca traz o valor
//   deles, e numa tela de login a resposta é "precisa_login" (com aviso do Windows).
// - O perfil fica em <dados do app>/browser-profile, nunca no Chrome normal do dono.
// - O Chrome é controlado pelo protocolo de depuração, com porta escolhida pelo
//   sistema e só em 127.0.0.1 (o padrão do Chrome).
// - Para os agentes o Chrome roda sem janela (headless). Um perfil só pode estar
//   aberto num Chrome por vez: com a janela do dono aberta, as abas dos agentes
//   abrem nela.
// - Downloads, pop-ups, diálogos e permissões (câmera, localização...) bloqueados.
import { app } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Browser, BrowserContext, Page } from 'playwright-core'
import type { WebBrowserInfo } from '../../shared/types'

/** Abas por conversa (ou passo de automação) ao mesmo tempo. */
export const MAX_TABS = 3
/** Aba sem uso por este tempo fecha sozinha. */
const TAB_IDLE_MS = 10 * 60_000
/** Chrome sem janela e sem abas dos agentes fecha depois deste tempo (libera memória). */
const BROWSER_IDLE_MS = 2 * 60_000
const LOAD_TIMEOUT_MS = 45_000
const ACTION_TIMEOUT_MS = 15_000
const MAX_TEXT = 8_000
const MAX_ELEMENTS = 150
const WINDOW = { width: 1366, height: 900 }

// ---------------------------------------------------------------------------
// Preferências (web-browser.json): sites permitidos e as contas vistas por último.

interface Stored {
  allowedSites: string[]
  accounts: string[]
}

let stored: Stored | null = null

function storeFile(): string {
  return join(app.getPath('userData'), 'web-browser.json')
}

export function profileDir(): string {
  return join(app.getPath('userData'), 'browser-profile')
}

async function load(): Promise<Stored> {
  if (stored) return stored
  try {
    const raw = JSON.parse(await readFile(storeFile(), 'utf8')) as Partial<Stored>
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
    await writeFile(`${file}.tmp`, JSON.stringify(next, null, 2), 'utf8')
    await rename(`${file}.tmp`, file)
    stored = next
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

export async function setAllowedSites(sites: string[]): Promise<void> {
  const clean = [...new Set(sites.map(cleanSite).filter((s): s is string => !!s))].slice(0, 50)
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

interface Instance {
  mode: 'visible' | 'hidden'
  /** null = Chrome que já estava aberto com o perfil (o app reiniciou ou caiu antes). */
  proc: ChildProcess | null
  browser: Browser
  context: BrowserContext
  closing: boolean
}

let instance: Instance | null = null
let launching: Promise<Instance> | null = null
let idleSince = Date.now()

/** Avisos para a tela (janela abriu/fechou, contas mudaram) e para o Windows. */
interface Hooks {
  changed(info: WebBrowserInfo): void
  notify(title: string, body: string): void
}

let hooks: Hooks = { changed: () => undefined, notify: () => undefined }

export function setHooks(next: Hooks): void {
  hooks = next
}

async function changed(): Promise<void> {
  hooks.changed(await info())
}

export async function info(): Promise<WebBrowserInfo> {
  const saved = await load()
  return {
    browser: browserPath()?.name ?? null,
    running: instance && !instance.closing ? instance.mode : null,
    accounts: saved.accounts,
    allowedSites: saved.allowedSites
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Liga o app ao Chrome pela porta de depuração e aplica os bloqueios. */
async function connect(
  port: string,
  mode: 'visible' | 'hidden',
  proc: ChildProcess | null
): Promise<Instance> {
  const { chromium } = await import('playwright-core')
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 15_000 })
  const context = browser.contexts()[0]
  try {
    const cdp = await browser.newBrowserCDPSession()
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' })
    for (const name of [
      'geolocation',
      'notifications',
      'videoCapture',
      'audioCapture',
      'midi',
      'clipboardReadWrite'
    ]) {
      await cdp
        .send('Browser.setPermission', { permission: { name }, setting: 'denied' })
        .catch(() => undefined)
    }
  } catch {
    // Sem esses bloqueios o navegador ainda funciona; o Chrome pergunta antes de cada um.
  }

  const created: Instance = { mode, proc, browser, context, closing: false }
  // "Desconectou" = o Chrome fechou (o dono fechou a janela, ou o processo saiu).
  browser.once('disconnected', () => {
    if (instance === created) instance = null
    closeTabsWhere(() => true, 'o navegador fechou')
    void changed()
    // O dono fechou a janela em que entrou nas contas: confere em quais sites ficou logado.
    if (mode === 'visible' && !created.closing) void refreshAccounts()
  })
  return created
}

/**
 * Chrome que ficou aberto com o perfil de uma vez anterior do app (o app reiniciou ou
 * caiu sem fechá-lo): em vez de falhar com "perfil em uso", o app volta a usá-lo.
 */
async function adopt(): Promise<Instance | null> {
  let port = ''
  try {
    port = (await readFile(join(profileDir(), 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim()
  } catch {
    return null
  }
  if (!/^\d+$/.test(port)) return null
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(1500)
    })
    // No modo sem janela atual, o "HeadlessChrome" aparece só no User-Agent.
    const version = (await response.json()) as { Browser?: string; 'User-Agent'?: string }
    const headless = /Headless/i.test(`${version.Browser ?? ''} ${version['User-Agent'] ?? ''}`)
    return await connect(port, headless ? 'hidden' : 'visible', null)
  } catch {
    return null
  }
}

async function launch(mode: 'visible' | 'hidden'): Promise<Instance> {
  const found = browserPath()
  if (!found) {
    throw new Error(
      'O navegador com login usa o Google Chrome, que não foi encontrado neste computador. Instale o Chrome e tente de novo.'
    )
  }
  const adopted = await adopt()
  if (adopted) {
    // Com janela serve para tudo; sem janela não serve para o dono entrar nas contas.
    if (adopted.mode === 'visible' || mode === 'hidden') return adopted
    instance = adopted
    await shutdown(adopted)
  }
  const dir = profileDir()
  await mkdir(dir, { recursive: true })
  // O Chrome escreve aqui a porta que o sistema escolheu; um arquivo velho enganaria.
  const portFile = join(dir, 'DevToolsActivePort')
  await unlink(portFile).catch(() => undefined)

  const args = [
    `--user-data-dir=${dir}`,
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    `--window-size=${WINDOW.width},${WINDOW.height}`
  ]
  if (mode === 'hidden') args.push('--headless=new', 'about:blank')
  else args.push('https://accounts.google.com/')

  const proc = spawn(found.path, args, { stdio: 'ignore', windowsHide: mode === 'hidden' })
  let exited = false
  proc.once('exit', () => {
    exited = true
  })

  let port: string | null = null
  for (let i = 0; i < 100 && !port && !exited; i++) {
    try {
      port = (await readFile(portFile, 'utf8')).split('\n')[0].trim() || null
    } catch {
      await sleep(200)
    }
  }
  if (!port) {
    proc.kill()
    // O Chrome sai logo quando outro Chrome já está com este perfil aberto.
    throw new Error(
      exited
        ? 'O navegador com login já está aberto em outra janela. Feche essa janela e tente de novo.'
        : 'O Chrome não respondeu ao abrir. Tente de novo em instantes.'
    )
  }
  try {
    return await connect(port, mode, proc)
  } catch (err) {
    proc.kill()
    throw err
  }
}

/** O Chrome para os agentes: o que estiver aberto, ou um novo sem janela. */
async function ensure(): Promise<Instance> {
  if (instance && !instance.closing) return instance
  if (launching) return launching
  launching = launch('hidden')
    .then((created) => {
      instance = created
      idleSince = Date.now()
      startIdleTimer()
      void changed()
      return created
    })
    .finally(() => {
      launching = null
    })
  return launching
}

/**
 * Fecha o Chrome do jeito certo (Browser.close), para ele gravar os cookies no disco;
 * se não fechar em 5 segundos, encerra o processo.
 */
async function shutdown(target: Instance | null = instance): Promise<void> {
  if (!target || target.closing) return
  target.closing = true
  closeTabsWhere(() => true, 'o navegador fechou')
  // Fechou de vez quando a ligação cai (vale também para o Chrome reaproveitado, sem processo).
  const gone = new Promise<void>((resolve) => {
    if (!target.browser.isConnected()) resolve()
    else target.browser.once('disconnected', () => resolve())
  })
  try {
    if (target.mode === 'hidden') await saveAccounts(target.context)
    const cdp = await target.browser.newBrowserCDPSession()
    await cdp.send('Browser.close')
  } catch {
    // Já fechado, ou sem resposta: o kill abaixo resolve.
  }
  await Promise.race([gone, sleep(5000)])
  if (target.proc && target.proc.exitCode === null) target.proc.kill()
  await Promise.race([gone, sleep(2000)])
  // Dá tempo de o processo sair e soltar o perfil.
  if (target.proc && target.proc.exitCode === null) {
    await new Promise<void>((resolve) => {
      target.proc?.once('exit', () => resolve())
      setTimeout(resolve, 3000)
    })
  }
  if (instance === target) instance = null
  void changed()
}

/** Ao sair do app: fecha o Chrome (as abas dos agentes e a janela do dono). */
export function shutdownAll(): Promise<void> {
  return shutdown()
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
      .filter((c) => c.secure && c.httpOnly && c.expires > now + 86_400)
      // O Google grava cookies seguros até para quem só visitou a página (NID, AEC...):
      // nele, só os cookies da sessão da conta contam.
      .filter((c) => !/(^|\.)google\.[a-z.]+$/.test(c.domain) || GOOGLE_SESSION.test(c.name))
      .map((c) => siteOfCookie(c.domain))
  )
  const accounts = [...sites].sort().slice(0, 30)
  await update((current) => ({ ...current, accounts }))
}

/** Abre o perfil sem janela só para ver as contas, se ninguém estiver usando. */
async function refreshAccounts(): Promise<void> {
  // O Chrome demora um pouco para soltar o perfil depois de fechar a janela.
  for (let attempt = 0; attempt < 3; attempt++) {
    await sleep(1500)
    if (instance || launching) return
    try {
      const created = await launch('hidden')
      instance = created
      await shutdown(created)
      return
    } catch {
      // Tenta de novo logo depois.
    }
  }
}

/** Abre a janela do Chrome para o dono entrar nas contas. */
export async function openLogin(): Promise<void> {
  if (instance?.mode === 'visible' && !instance.closing) {
    const page = instance.context.pages()[0] ?? (await instance.context.newPage())
    await page.bringToFront().catch(() => undefined)
    return
  }
  if (launching) await launching.catch(() => undefined)
  // Sem janela, com os agentes: fecha (as abas deles fecham) e abre de novo com janela.
  await shutdown()
  const created = await launch('visible')
  instance = created
  void changed()
}

/** Sai de todas as contas: fecha o Chrome e apaga o perfil inteiro. */
export async function signOutAll(): Promise<void> {
  if (launching) await launching.catch(() => undefined)
  await shutdown()
  // Logo depois de fechar, o Chrome às vezes ainda segura algum arquivo do perfil.
  let lastError: unknown = null
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await rm(profileDir(), { recursive: true, force: true })
      lastError = null
      break
    } catch (err) {
      lastError = err
      await sleep(1000)
    }
  }
  if (lastError) {
    throw new Error(
      'Não foi possível apagar as contas: o Chrome do The Tree ainda está aberto. Feche a janela dele e tente de novo.'
    )
  }
  await update((current) => ({ ...current, accounts: [] }))
  void changed()
}

// ---------------------------------------------------------------------------
// Abas dos agentes.

interface Tab {
  id: string
  /** Conversa (ou passo de automação) que abriu a aba: só ela pode usar. */
  owner: string
  page: Page
  lastUsed: number
  /** Último site que não era tela de login (para dizer onde o dono precisa entrar). */
  site: string
  /** Pop-ups bloqueados desde a última resposta. */
  popups: string[]
  /** Navegações recusadas por estarem fora dos sites permitidos. */
  blocked: string[]
}

const tabs = new Map<string, Tab>()
let tabCounter = 0
let idleTimer: NodeJS.Timeout | null = null

function startIdleTimer(): void {
  if (idleTimer) return
  idleTimer = setInterval(() => {
    const now = Date.now()
    closeTabsWhere((tab) => now - tab.lastUsed > TAB_IDLE_MS, 'ficou 10 minutos parada')
    if (tabs.size > 0) idleSince = now
    if (instance?.mode === 'hidden' && tabs.size === 0 && now - idleSince > BROWSER_IDLE_MS) {
      void shutdown()
    }
    if (!instance && tabs.size === 0 && idleTimer) {
      clearInterval(idleTimer)
      idleTimer = null
    }
  }, 30_000)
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
  if (tabs.size === 0) idleSince = Date.now()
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

const loginNoticeAt = new Map<string, number>()

/** Monta a resposta "precisa_login" e avisa o dono no Windows (no máximo 1 vez por minuto por site). */
function needsLogin(tab: Tab, url: string) {
  const site = tab.site || hostOf(url)
  const message = `precisa_login: peça ao dono para entrar em ${site} em Conectores → Navegador com login. Não tente entrar na conta.`
  const last = loginNoticeAt.get(site) ?? 0
  if (Date.now() - last > 60_000) {
    loginNoticeAt.set(site, Date.now())
    hooks.notify(
      'Um agente precisa que você entre numa conta',
      `Entre em ${site} no navegador com login: Conectores → Navegador com login → Abrir para entrar nas contas.`
    )
  }
  return { tab_id: tab.id, precisa_login: message, url, title: '' }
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
    // Formulário de login: senha visível marcada como senha atual, ou um formulário com
    // uma única senha e um campo de usuário. "Trocar senha" num painel logado (senha
    // fora de formulário, "nova senha", ou várias senhas no mesmo formulário) não conta.
    login_form: [...document.querySelectorAll('input')].some((el) => {
      if (!isPassword(el) || !visible(el) || /new-password/i.test(el.autocomplete)) return false
      if (/current-password/i.test(el.autocomplete)) return true
      if (!el.form) return false
      const fields = [...el.form.elements].filter((o) => o.tagName === 'INPUT' && visible(o))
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

/** Retrato da aba para o agente (ou "precisa_login", se caiu numa tela de login). */
async function portrait(tab: Tab) {
  const { page } = tab
  let snap: Snapshot
  try {
    snap = (await page.evaluate(SNAPSHOT)) as Snapshot
  } catch {
    // A página trocou no meio da leitura: espera e tenta de novo.
    await settle(page)
    snap = (await page.evaluate(SNAPSHOT)) as Snapshot
  }
  if (isLoginUrl(snap.url) || snap.login_form) return needsLogin(tab, snap.url)
  tab.site = hostOf(snap.url) || tab.site
  const extras: Record<string, unknown> = {}
  if (tab.popups.length) extras.popups_bloqueados = tab.popups.splice(0)
  if (tab.blocked.length) {
    extras.fora_dos_sites_permitidos = tab.blocked.splice(0)
    extras.aviso =
      'Estes endereços estão fora dos sites permitidos e não abriram. Para liberar, o dono adiciona o site em Conectores → Navegador com login.'
  }
  return {
    tab_id: tab.id,
    title: snap.title,
    url: snap.url,
    text: snap.text.slice(0, MAX_TEXT),
    ...(snap.text.length > MAX_TEXT ? { text_truncated: true } : {}),
    elements: snap.elements,
    scroll: snap.scroll,
    ...extras
  }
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

async function blockedMessage(url: string): Promise<string | null> {
  const { allowedSites } = await load()
  if (siteAllowed(new URL(url).hostname, allowedSites)) return null
  return `O site ${hostOf(url)} não está entre os sites permitidos do navegador com login (${allowedSites.join(', ')}). Para liberar, o dono adiciona o site em Conectores → Navegador com login.`
}

/** Prepara uma aba nova: agente sem "Headless", bloqueios e sites permitidos. */
async function preparePage(tab: Tab, mode: 'visible' | 'hidden'): Promise<void> {
  const { page } = tab
  page.setDefaultTimeout(ACTION_TIMEOUT_MS)
  if (mode === 'hidden') {
    // Sem janela o Chrome se apresenta como "HeadlessChrome"; alguns sites bloqueiam.
    try {
      const cdp = await page.context().newCDPSession(page)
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
  }
  // Pop-ups: fecha e conta ao agente o endereço (ele pode abrir com web_open).
  page.on('popup', (popup) => {
    tab.popups.push(popup.url())
    void popup.close().catch(() => undefined)
  })
  // Alertas e confirmações travariam a página esperando um clique.
  page.on('dialog', (dialog) => void dialog.dismiss().catch(() => undefined))
  const { allowedSites } = await load()
  if (allowedSites.length > 0) {
    await page.route('**/*', (route) => {
      const request = route.request()
      if (!request.isNavigationRequest() || request.frame() !== page.mainFrame()) {
        return void route.continue().catch(() => undefined)
      }
      const url = request.url()
      // Tela de login passa: assim o agente recebe "precisa_login" em vez de um erro.
      if (siteAllowed(new URL(url).hostname, allowedSites) || isLoginUrl(url)) {
        return void route.continue().catch(() => undefined)
      }
      tab.blocked.push(url)
      return void route.abort('blockedbyclient').catch(() => undefined)
    })
  }
}

export async function openTab(owner: string, rawUrl: unknown) {
  const url = normalizeUrl(rawUrl)
  const refused = await blockedMessage(url)
  if (refused) throw new Error(refused)
  const mine = [...tabs.values()].filter((t) => t.owner === owner)
  if (mine.length >= MAX_TABS) {
    throw new Error(
      `Já há ${MAX_TABS} abas abertas nesta conversa (${mine.map((t) => t.id).join(', ')}). Feche uma com web_close ou use uma delas.`
    )
  }
  const browser = await ensure()
  const page = await browser.context.newPage()
  const tab: Tab = {
    id: `aba-${++tabCounter}`,
    owner,
    page,
    lastUsed: Date.now(),
    site: hostOf(url),
    popups: [],
    blocked: []
  }
  tabs.set(tab.id, tab)
  page.once('close', () => {
    if (tabs.get(tab.id) === tab) {
      tabs.delete(tab.id)
      closedReason.set(tab.id, 'a aba foi fechada no navegador')
    }
  })
  try {
    await preparePage(tab, browser.mode)
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: LOAD_TIMEOUT_MS })
    } catch (err) {
      const message = (err as Error).message ?? String(err)
      if (tab.blocked.length === 0 && !/ERR_ABORTED|Timeout/i.test(message)) {
        const code = message.match(/ERR_[A-Z_]+/)?.[0]
        throw new Error(code ? `O site não abriu (${code}).` : `O site não abriu: ${message}`)
      }
    }
    await settle(page)
    return await portrait(tab)
  } catch (err) {
    closeTabsWhere((t) => t === tab, 'deu erro ao abrir')
    throw err
  }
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

export async function click(owner: string, id: unknown, ref: unknown) {
  const tab = tabOf(owner, id)
  await mustExist(tab, String(ref))
  await locate(tab, ref).click({ timeout: ACTION_TIMEOUT_MS })
  await settle(tab.page)
  return portrait(tab)
}

export async function type(
  owner: string,
  id: unknown,
  ref: unknown,
  text: unknown,
  submit: boolean
) {
  const tab = tabOf(owner, id)
  if (typeof text !== 'string') throw new Error('Informe o texto em "text".')
  // Tela de login: quem entra nas contas é o dono, nunca o agente.
  const now = (await tab.page.evaluate(SNAPSHOT)) as Snapshot
  if (isLoginUrl(now.url) || now.login_form) return needsLogin(tab, now.url)
  await mustExist(tab, String(ref))
  const target = locate(tab, ref)
  const kind = (await target.getAttribute('type'))?.toLowerCase() ?? ''
  const autocomplete = (await target.getAttribute('autocomplete')) ?? ''
  if (kind === 'password' || /password/i.test(autocomplete)) {
    throw new Error(
      'Recusado: este é um campo de senha. Os agentes nunca digitam senhas; peça ao dono para entrar na conta em Conectores → Navegador com login.'
    )
  }
  await target.fill(text, { timeout: ACTION_TIMEOUT_MS })
  if (submit) await target.press('Enter')
  await settle(tab.page)
  return portrait(tab)
}

export async function select(owner: string, id: unknown, ref: unknown, option: unknown) {
  const tab = tabOf(owner, id)
  if (typeof option !== 'string' || !option.trim()) {
    throw new Error('Informe em "option" o texto da opção a escolher.')
  }
  await mustExist(tab, String(ref))
  const target = locate(tab, ref)
  try {
    await target.selectOption({ label: option.trim() }, { timeout: ACTION_TIMEOUT_MS })
  } catch {
    await target.selectOption(option.trim(), { timeout: ACTION_TIMEOUT_MS })
  }
  await settle(tab.page)
  return portrait(tab)
}

export async function scroll(owner: string, id: unknown, direction: unknown, ref: unknown) {
  const tab = tabOf(owner, id)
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
  const image = await tab.page.screenshot({
    type: 'jpeg',
    quality: 70,
    fullPage,
    timeout: 30_000
  })
  return { image: image.toString('base64'), title: await tab.page.title(), url: tab.page.url() }
}

export function close(owner: string, id: unknown): string {
  const tab = tabOf(owner, id)
  closeTabsWhere((t) => t === tab, 'fechada com web_close')
  return `Aba ${tab.id} fechada.`
}

/** Teste do conector: abre uma página simples sem janela e lê o título. */
export async function test(): Promise<string> {
  const owner = `teste-${Date.now()}`
  try {
    const page = await openTab(owner, 'https://example.com')
    return `O navegador com login funciona: abriu example.com no ${browserPath()?.name ?? 'Chrome'} e leu o título "${page.title}".`
  } finally {
    closeTabsOf(owner)
  }
}
