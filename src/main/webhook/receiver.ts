// Receptor das chamadas de fora (S15): a única porta que o túnel alcança. Uma rota, um método e
// duas respostas: "recebido" ou 404, igual para todo o resto.
//
// Só importa o que é do Node, de propósito: daqui não se chega às ferramentas dos agentes, aos
// arquivos nem a nada do app. O teste confere.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'

/** O id (22 letras) é só o endereço; quem autoriza é a chave, no cabeçalho. */
const ROUTE = /^\/chamada\/([A-Za-z0-9_-]{22})$/
const KEY = /^Bearer ([A-Za-z0-9_-]{43})$/
/** Cabe o texto máximo mesmo com letras que ocupam 4 bytes. */
const MAX_BYTES = 80_000
const BODY_MS = 10_000
const DRAIN_MS = 1000

export interface Desk {
  /** Nome do endereço público; pedido com outro nome não é para cá. */
  host(): string | null
  /**
   * Confere a chave e os limites ANTES de o texto ser lido. null = recusado. Senão, uma função que
   * recebe o texto (null = grande demais, ilegível ou demorou) e diz se a chamada entrou.
   */
  check(id: string, key: string): Promise<((text: string | null) => Promise<boolean>) | null>
}

const GONE =
  'HTTP/1.1 404 Not Found\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: 3\r\nConnection: close\r\n\r\n404'

function answer(res: ServerResponse, ok: boolean): void {
  const body = ok ? 'recebido' : '404'
  res.sendDate = false
  res.writeHead(ok ? 200 : 404, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    Connection: 'close'
  })
  res.end(body)
}

/**
 * O resto de um pedido recusado passa sem ser guardado, por no máximo um segundo: cortar no meio
 * apagaria o 404, e a falta dele contaria a quem chama que algo foi diferente.
 */
function drain(req: IncomingMessage): Promise<void> {
  if (req.complete || req.destroyed) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, DRAIN_MS)
    const done = (): void => {
      clearTimeout(timer)
      resolve()
    }
    req.once('end', done).once('close', done).resume()
  })
}

/** O texto inteiro, ou null se passou do tamanho, do tempo ou não é texto. */
function readBody(req: IncomingMessage, wait: number): Promise<string | null> {
  if (Number(req.headers['content-length'] ?? 0) > MAX_BYTES) return Promise.resolve(null)
  return new Promise((resolve) => {
    const parts: Buffer[] = []
    let size = 0
    const end = (value: string | null): void => {
      clearTimeout(timer)
      req.pause()
      resolve(value)
    }
    const timer = setTimeout(() => end(null), wait)
    req.on('data', (part: Buffer) => {
      size += part.length
      if (size > MAX_BYTES) end(null)
      else parts.push(part)
    })
    req.on('error', () => end(null))
    req.on('aborted', () => end(null))
    req.on('end', () => {
      try {
        end(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)))
      } catch {
        end(null)
      }
    })
  })
}

async function handle(desk: Desk, req: IncomingMessage, wait: number): Promise<boolean> {
  const id = ROUTE.exec(req.url ?? '')?.[1]
  const key = KEY.exec(req.headers.authorization ?? '')?.[1]
  const host = desk.host()
  if (req.method !== 'POST' || !id || !key || !host || req.headers.host !== host) return false
  const take = await desk.check(id, key)
  return take ? take(await readBody(req, wait)) : false
}

export interface Receiver {
  port: number
  close(): Promise<void>
}

/** Escuta só neste computador, numa porta sorteada pelo Windows. */
export async function openReceiver(desk: Desk, wait = BODY_MS): Promise<Receiver> {
  const server: Server = createServer(
    { maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 15_000, connectionsCheckingInterval: 1000 },
    (req, res) => {
      void handle(desk, req, wait)
        .catch(() => false)
        .then(async (ok) => {
          await drain(req)
          answer(res, ok)
        })
    }
  )
  server.maxConnections = 20
  const refuse = (socket: Duplex): void => {
    socket.on('error', () => undefined)
    socket.end(GONE)
  }
  // WebSocket, CONNECT, "Expect" e pedido malformado: a mesma resposta.
  server.on('upgrade', (_req, socket) => refuse(socket))
  server.on('connect', (_req, socket) => refuse(socket))
  server.on('checkContinue', (req, res) => server.emit('request', req, res))
  server.on('checkExpectation', (req, res) => answer(res, false))
  server.on('clientError', (_err, socket) => (socket.writable ? refuse(socket) : socket.destroy()))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
      })
  }
}
