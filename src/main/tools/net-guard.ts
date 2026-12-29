// Trava de rede do navegador dos agentes (regra S18, letra f).
//
// O Chrome dos agentes não fala com a rede sozinho: tudo sai por um intermediário do app,
// que resolve o nome, recusa endereço deste computador ou da rede interna (roteador,
// impressora, servidor da empresa) e conecta naquele mesmo endereço que conferiu. Conferir
// o nome antes e deixar o Chrome resolver de novo depois não serviria: um site mal
// intencionado responde um endereço público na primeira vez e um interno na segunda.
//
// Vale para qualquer pedido da página, não só para a página: imagem, script, WebSocket.
// A única exceção é localhost numa porta que o dono liberou no projeto, para o agente ver
// o site que está construindo, e só no navegador sem as contas.
import { lookup as dnsLookup } from 'node:dns/promises'
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type ServerResponse
} from 'node:http'
import { BlockList, connect, isIP, type AddressInfo, type Socket } from 'node:net'
import { networkInterfaces } from 'node:os'
import type { Duplex } from 'node:stream'

const CONNECT_TIMEOUT_MS = 20_000

/** IPv4 que não é da internet pública (RFC 6890 e afins). */
const PRIVATE_V4 = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
] as const) {
  PRIVATE_V4.addSubnet(net, bits, 'ipv4')
}

// No IPv6 é ao contrário: só 2000::/3 é internet pública, e dela saem as faixas que levam
// um IPv4 dentro (túneis) ou são de exemplo.
const PUBLIC_V6 = new BlockList()
PUBLIC_V6.addSubnet('2000::', 3, 'ipv6')
const PRIVATE_V6 = new BlockList()
for (const [net, bits] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20]
] as const) {
  PRIVATE_V6.addSubnet(net, bits, 'ipv6')
}

/** A rede em que este computador está agora: em IPv6 os aparelhos de casa têm endereço público. */
function ownNetwork(): BlockList {
  const own = new BlockList()
  for (const list of Object.values(networkInterfaces())) {
    for (const { address, family, cidr } of list ?? []) {
      const type = family === 'IPv6' ? 'ipv6' : 'ipv4'
      const bits = Number(cidr?.split('/')[1])
      // Só o que é público: o resto já é recusado. E a faixa ::/64, do "::1", cobriria também
      // todo IPv4 (o BlockList o compara como ::ffff:a.b.c.d), recusando a internet inteira.
      if (type === 'ipv6') {
        if (PUBLIC_V6.check(address, type)) own.addSubnet(address, 64, type)
      } else if (bits > 0) own.addSubnet(address, bits, type)
    }
  }
  return own
}

/** Endereço deste computador, da rede interna ou reservado: o navegador nunca vai lá. */
export function isInternal(ip: string): boolean {
  const kind = isIP(ip)
  // Com "%" vem o nome da placa de rede: só existe em endereço local.
  if (kind === 0 || ip.includes('%')) return true
  if (kind === 4) return PRIVATE_V4.check(ip, 'ipv4') || ownNetwork().check(ip, 'ipv4')
  return (
    !PUBLIC_V6.check(ip, 'ipv6') || PRIVATE_V6.check(ip, 'ipv6') || ownNetwork().check(ip, 'ipv6')
  )
}

/** Como o intermediário chega à rede. Só os testes trocam. */
export const network = {
  lookup: async (host: string): Promise<string[]> =>
    (await dnsLookup(host, { all: true, verbatim: false })).map((a) => a.address),
  dial: (ip: string, port: number): Socket => connect({ host: ip, port })
}

export const LOOPBACK = /^(localhost|127\.0\.0\.1|::1)$/i

class Refused extends Error {}

/** Os endereços onde conectar, já conferidos; erro se o destino não pode. */
async function destination(host: string, port: number, localPorts: number[]): Promise<string[]> {
  if (LOOPBACK.test(host) && localPorts.includes(port)) return ['127.0.0.1', '::1']
  if (LOOPBACK.test(host) || /\.localhost$/i.test(host)) throw new Refused(host)
  const found = isIP(host) ? [host] : await network.lookup(host)
  // Basta um endereço interno na lista para recusar tudo: o site não escolhe qual vale.
  if (found.length === 0 || found.some(isInternal)) throw new Refused(host)
  return found
}

/** Conecta no primeiro endereço que responder. */
async function open(addresses: string[], port: number): Promise<Socket> {
  let last: unknown = null
  for (const ip of addresses) {
    try {
      return await new Promise<Socket>((resolve, reject) => {
        const socket = network.dial(ip, port)
        const fail = (err: Error): void => {
          socket.destroy()
          reject(err)
        }
        socket.setTimeout(CONNECT_TIMEOUT_MS, () => fail(new Error('Sem resposta.')))
        socket.once('error', fail)
        socket.once('connect', () => {
          socket.off('error', fail)
          socket.setTimeout(0)
          resolve(socket)
        })
      })
    } catch (err) {
      last = err
    }
  }
  throw last
}

const bare = (host: string): string => host.replace(/^\[|\]$/g, '')

export interface NetGuard {
  /** Endereço do intermediário, para `--proxy-server` ou o `proxy` do contexto. */
  server: string
  /** Destinos recusados desde a última leitura, para o agente saber por que não abriu. */
  takeRefused(): string[]
  close(): void
}

/** Abre um intermediário. `localPorts`: portas de localhost que o dono liberou no projeto. */
export async function openGuard(localPorts: () => Promise<number[]>): Promise<NetGuard> {
  const refused = new Set<string>()
  const sockets = new Set<Duplex>()

  const reach = async (host: string, port: number): Promise<Socket> => {
    try {
      return await open(await destination(host, port, await localPorts()), port)
    } catch (err) {
      if (err instanceof Refused && refused.size < 20) refused.add(`${host}:${port}`)
      throw err
    }
  }

  const forward = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const deny = (code: number): void => {
      if (res.headersSent) res.destroy()
      else res.writeHead(code, { Connection: 'close' }).end()
    }
    let url: URL
    try {
      // Só pedido de intermediário ("GET http://site/..."): uma página que descobrisse esta
      // porta e a chamasse direto não acha nada aqui.
      url = new URL(req.url ?? '')
      if (url.protocol !== 'http:') throw new Error('Só http.')
    } catch {
      deny(400)
      return
    }
    try {
      const socket = await reach(bare(url.hostname), Number(url.port || 80))
      const headers: IncomingMessage['headers'] = { ...req.headers, host: url.host, connection: 'close' }
      delete headers['proxy-connection']
      delete headers['proxy-authorization']
      const out = httpRequest(
        { createConnection: () => socket, method: req.method, path: url.pathname + url.search, headers },
        (answer) => {
          res.writeHead(answer.statusCode ?? 502, answer.statusMessage, answer.headers)
          answer.pipe(res)
          answer.on('error', () => res.destroy())
        }
      )
      out.on('error', () => deny(502))
      res.on('close', () => out.destroy())
      req.pipe(out)
    } catch (err) {
      deny(err instanceof Refused ? 403 : 502)
    }
  }

  const tunnel = async (target: string, client: Duplex, head: Buffer): Promise<void> => {
    client.on('error', () => client.destroy())
    try {
      const url = new URL(`http://${target}`)
      // `new URL` some com a porta 80, a padrão do http.
      const remote = await reach(bare(url.hostname), Number(url.port || 80))
      remote.on('error', () => client.destroy())
      remote.on('close', () => client.destroy())
      client.on('close', () => remote.destroy())
      if (client.destroyed) {
        remote.destroy()
        return
      }
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length) remote.write(head)
      remote.pipe(client)
      client.pipe(remote)
    } catch (err) {
      client.end(`HTTP/1.1 ${err instanceof Refused ? '403 Forbidden' : '502 Bad Gateway'}\r\n\r\n`)
    }
  }

  const server = createServer((req, res) => void forward(req, res))
  server.on('connect', (req, client, head) => void tunnel(req.url ?? '', client, head))
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    server: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    takeRefused() {
      const list = [...refused]
      refused.clear()
      return list
    },
    close() {
      server.close()
      for (const socket of sockets) socket.destroy()
    }
  }
}
