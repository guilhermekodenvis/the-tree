// Sobe e desce o programa do túnel (cloudflared). O app não configura a Cloudflare e não guarda nem
// abre a credencial dela: escreve um arquivo de configuração local com um destino só, a porta do
// receptor, e aponta para o arquivo que o dono indicou. A linha de comando leva só o caminho dessa
// configuração. O destino fica aqui, e não no site do provedor, para ninguém o trocar de fora.
import { app } from 'electron'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join } from 'node:path'
import type { TunnelStatus } from '../../shared/webhook'
import { findCommand } from '../mcp/command'
import type { Tunnel } from './store'

const FIRST_WAIT_MS = 2000
const MAX_WAIT_MS = 60_000

const folder = (): string => join(app.getPath('userData'), 'tunnel')
const configFile = (): string => join(folder(), 'config.yml')
const pidFile = (): string => join(folder(), 'pid.txt')

type Command = { program: string; args: string[] }
let pretend: Command | null = null
/** Só para os testes e para o simulador: roda outro programa no lugar do cloudflared. */
export function pretendTunnel(command: Command | null): void {
  pretend = command
}

/** Onde o instalador e o winget o põem, além do PATH, que só muda quando o app abre de novo. */
export function findTunnelProgram(): string | null {
  if (pretend) return pretend.program
  const found = findCommand('cloudflared')
  if (found && isAbsolute(found) && /\.exe$/i.test(found)) return found
  const places: [string | undefined, ...string[]][] = [
    [process.env['ProgramFiles(x86)'], 'cloudflared', 'cloudflared.exe'],
    [process.env.ProgramFiles, 'cloudflared', 'cloudflared.exe'],
    [process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe']
  ]
  return places.flatMap(([base, ...rest]) => (base ? [join(base, ...rest)] : [])).find((p) => existsSync(p)) ?? null
}

const UUID = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.json$/i
/** O nome do arquivo é o número do túnel: assim o app não precisa abrir a credencial. */
export const tunnelIdOf = (file: string): string | null => UUID.exec(basename(file))?.[1] ?? null

/** Um texto entre aspas de JSON também é um texto de YAML: nada nele vira outra linha. */
export function tunnelConfig({ address, file }: Tunnel, port: number): string {
  const q = JSON.stringify
  return [
    '# Escrito pelo The Tree a cada vez que o túnel abre. Um destino só; o resto responde 404.',
    `tunnel: ${q(tunnelIdOf(file) ?? '')}`,
    `credentials-file: ${q(file)}`,
    'no-autoupdate: true',
    'metrics: "127.0.0.1:0"',
    'ingress:',
    `  - hostname: ${q(address)}`,
    "    path: '^/chamada/[A-Za-z0-9_-]{22}$'",
    `    service: ${q(`http://127.0.0.1:${port}`)}`,
    '  - service: http_status:404',
    ''
  ].join('\n')
}

/** Variáveis TUNNEL_* do Windows mandariam mais que o arquivo de configuração. */
const cleanEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(TUNNEL_|CLOUDFLARED_)/i.test(name)))

let child: ChildProcess | null = null
let wanted: { tunnel: Tunnel; port: number } | null = null
let retry: NodeJS.Timeout | null = null
let wait = FIRST_WAIT_MS
let status: TunnelStatus = 'closed'
let told: () => void = () => undefined

export const tunnelStatus = (): TunnelStatus => status
export const onTunnelStatus = (listener: () => void): void => void (told = listener)

function become(next: TunnelStatus): void {
  if (status === next) return
  status = next
  told()
}

/**
 * O app caiu com o túnel aberto: o programa ficaria de pé, apontando para uma porta que outro
 * serviço pode pegar. Encerra só o processo que está usando a NOSSA configuração.
 */
export async function closeLeftover(): Promise<void> {
  const pid = Number(await readFile(pidFile(), 'utf8').catch(() => ''))
  if (!Number.isInteger(pid) || pid <= 0) return
  const script =
    '$p = Get-CimInstance Win32_Process -Filter "ProcessId = $env:TREE_PID"; ' +
    'if ($p -and $p.CommandLine -and $p.CommandLine.Contains($env:TREE_CONFIG)) { Stop-Process -Id $p.ProcessId -Force }'
  await new Promise<void>((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 30_000, env: { ...process.env, TREE_PID: String(pid), TREE_CONFIG: configFile() } },
      () => resolve()
    )
  })
  await rm(pidFile(), { force: true })
}

/** Tenta abrir outra vez, com espera cada vez maior. */
function later(): void {
  become('retrying')
  retry = setTimeout(launch, wait)
  wait = Math.min(wait * 2, MAX_WAIT_MS)
}

function launch(): void {
  retry = null
  const program = findTunnelProgram()
  if (!wanted || !program) return become('closed')
  // A cada abertura, também na volta de uma queda: o arquivo pode ter sido trocado enquanto isso, e o
  // destino seria outro. Sem conseguir escrever, não abre; tenta de novo como numa queda.
  try {
    mkdirSync(folder(), { recursive: true })
    writeFileSync(configFile(), tunnelConfig(wanted.tunnel, wanted.port), 'utf8')
  } catch (err) {
    console.error('Não deu para escrever a configuração do túnel:', err)
    return later()
  }
  become(wait === FIRST_WAIT_MS ? 'opening' : 'retrying')
  const args = [...(pretend?.args ?? []), 'tunnel', '--config', configFile(), '--no-autoupdate', 'run']
  const mine = spawn(program, args, { cwd: folder(), env: cleanEnv(), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
  child = mine
  if (mine.pid) void writeFile(pidFile(), String(mine.pid), 'utf8').catch(() => undefined)
  // Cada conexão com a Cloudflare tem um número; sem nenhuma, o endereço não responde.
  const open = new Set<string>()
  let rest = ''
  mine.stderr?.setEncoding('utf8').on('data', (part: string) => {
    const lines = (rest + part).split('\n')
    rest = (lines.pop() ?? '').slice(-4000)
    for (const line of lines) {
      const index = /connIndex=(\d+)/.exec(line)?.[1]
      if (index === undefined || child !== mine) continue
      if (/\bRegistered tunnel connection\b/.test(line)) open.add(index)
      else if (/Unregistered tunnel connection|Lost connection|Serve tunnel error|Connection terminated/i.test(line)) {
        open.delete(index)
      } else continue
      if (open.size > 0) wait = FIRST_WAIT_MS
      become(open.size > 0 ? 'open' : 'retrying')
    }
  })
  let over = false
  const ended = (): void => {
    if (over) return
    over = true
    if (child !== mine) return
    child = null
    if (!wanted) return become('closed')
    later()
  }
  mine.on('error', ended)
  mine.on('exit', ended)
}

export async function openTunnel(tunnel: Tunnel, port: number): Promise<void> {
  if (wanted && wanted.port === port && wanted.tunnel.address === tunnel.address && wanted.tunnel.file === tunnel.file) {
    // O programa pode ter sido instalado agora.
    if (!child && !retry) launch()
    return
  }
  await closeTunnel()
  wanted = { tunnel: { ...tunnel }, port }
  wait = FIRST_WAIT_MS
  launch()
}

export async function closeTunnel(): Promise<void> {
  wanted = null
  if (retry) clearTimeout(retry)
  retry = null
  const mine = child
  child = null
  if (mine && mine.exitCode === null && mine.signalCode === null) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000)
      mine.once('exit', () => (clearTimeout(timer), resolve()))
      mine.kill()
    })
  }
  await rm(pidFile(), { force: true }).catch(() => undefined)
  become('closed')
}
