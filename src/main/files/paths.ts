// Conferência de caminhos que não vieram do dono: de um agente ou de um link numa conversa.
import { lstat, readlink, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'

/** "\\servidor\pasta" ou "//servidor/pasta" (e as formas "\\?\" e "\\.\"). */
const NETWORK = /^[\\/]{2}/

export function isInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * Recusa caminho de rede ANTES de encostar nele: só de olhar o arquivo, o Windows se apresenta
 * ao servidor com a conta do dono. Um atalho no meio do caminho também pode levar à rede, então
 * cada um é lido sem ser seguido. `home`: pasta do projeto, que o dono pode ter posto na rede.
 */
export async function refuseNetwork(path: string, home?: string): Promise<void> {
  let current = path
  for (let hops = 0; hops < 40; hops++) {
    if (NETWORK.test(current)) {
      if (home && NETWORK.test(home) && isInside(resolve(home), resolve(current))) return
      throw new Error('Caminhos de rede não são aceitos aqui. Copie o arquivo para o projeto.')
    }
    const next = await followOne(resolve(current))
    if (next === null) return
    current = next
  }
  throw new Error('Este caminho tem atalhos demais.')
}

/** Troca o primeiro atalho do caminho pelo destino dele; null se não há nenhum. */
async function followOne(path: string): Promise<string | null> {
  const { root } = parse(path)
  const parts = path.slice(root.length).split(sep).filter(Boolean)
  let at = root
  for (let i = 0; i < parts.length; i++) {
    at = join(at, parts[i])
    const info = await lstat(at).catch(() => null)
    if (!info) return null
    if (!info.isSymbolicLink()) continue
    // "\\?\C:\x" é um caminho comum escrito por extenso; "\\?\UNC\..." é rede e fica como está.
    const target = (await readlink(at)).replace(/^\\\\\?\\(?=[a-z]:)/i, '')
    const rest = parts.slice(i + 1)
    return NETWORK.test(target) ? target : join(resolve(dirname(at), target), ...rest)
  }
  return null
}

/** O arquivo de verdade por trás do caminho, sem nunca passar pela rede. */
export async function realLocalPath(path: string, home?: string): Promise<string> {
  await refuseNetwork(path, home)
  return realpath(path)
}
