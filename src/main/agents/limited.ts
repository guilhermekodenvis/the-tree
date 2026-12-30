// O agente de uma execução com texto de fora (S15): sem comandos, sem internet, sem as ferramentas
// do app, e com arquivos só dentro da pasta do projeto. O pedido dele pode trazer ordens escritas por
// qualquer um, então a trava é do app: vale antes de cada ferramenta, e não depende do que ele lê.
import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isInside, refuseNetwork } from '../files/paths'

/** Tudo o que ele tem. */
export const LIMITED_TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Edit']

const REFUSED = 'Esta execução veio de fora do The Tree: '
/**
 * Arquivos que outros agentes obedecem ou que o computador roda sozinho: uma instrução de fora
 * gravada neles valeria depois, numa conversa com mais poder.
 */
const ORDERS = /^(claude|agents|gemini)(\..*)?\.md$/i

/** O destino de verdade, mesmo de um arquivo que ainda não existe. */
async function realTarget(path: string): Promise<string> {
  const missing: string[] = []
  for (let at = path; ; at = dirname(at)) {
    const found = await realpath(at).catch(() => null)
    if (found) return join(found, ...missing)
    if (dirname(at) === at) return path
    missing.unshift(basename(at))
  }
}

/** Por que ele não pode fazer isto; null = pode. */
export async function limitedProblem(
  cwd: string,
  tool: string,
  input: Record<string, unknown>
): Promise<string | null> {
  if (!LIMITED_TOOLS.includes(tool)) return `${REFUSED}só dá para ler e escrever arquivos do projeto.`
  const raw = tool === 'Glob' || tool === 'Grep' ? (input.path ?? '.') : input.file_path
  if (typeof raw !== 'string' || !raw || raw.includes('\0')) return `${REFUSED}falta o caminho do arquivo.`
  const outside = `${REFUSED}este caminho fica fora da pasta do projeto.`
  if (tool === 'Glob' || tool === 'Grep') {
    for (const pattern of [tool === 'Glob' ? input.pattern : null, input.glob]) {
      if (typeof pattern === 'string' && (isAbsolute(pattern) || /(^|[\\/{,])\.\.([\\/},]|$)|^~|^[a-z]:/i.test(pattern))) {
        return outside
      }
    }
  }
  const path = resolve(cwd, raw)
  try {
    await refuseNetwork(path, cwd)
  } catch {
    return outside
  }
  const [root, target] = [await realTarget(resolve(cwd)), await realTarget(path)]
  if (raw.startsWith('~') || !isInside(root, target)) return outside
  if (tool !== 'Write' && tool !== 'Edit') return null
  for (const part of [...relative(root, target).split(sep), ...relative(resolve(cwd), path).split(sep)]) {
    // "~1", ":" e ponto ou espaço no fim são outros jeitos de o Windows chegar ao mesmo arquivo.
    if (part.startsWith('.') || ORDERS.test(part) || /[:~]|[. ]$/.test(part)) {
      return `${REFUSED}este arquivo muda como outros programas agem, e não pode ser escrito.`
    }
  }
  return null
}
