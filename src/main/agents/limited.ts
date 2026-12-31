// O agente de uma execução com texto de fora (S15): sem comandos, sem internet, sem as ferramentas
// do app, e com arquivos só dentro da pasta do projeto. O pedido dele pode trazer ordens escritas por
// qualquer um, então a trava é do app: vale antes de cada ferramenta, e não depende do que ele lê.
// Ele só escreve em `recebidos`: um guia, uma skill ou um programa do projeto, trocado por ele, viraria
// ordem para um agente com mais poder. E não lê senhas: a resposta dele pode sair por e-mail.
import { mkdir, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isInside, refuseNetwork } from '../files/paths'

/** Tudo o que ele tem. */
export const LIMITED_TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Edit']

/** A única pasta em que ele escreve, dentro da do projeto. */
export const RECEIVED = 'recebidos'

const REFUSED = 'Esta execução veio de fora do The Tree: '
/**
 * Arquivos que outros agentes obedecem ou que o computador roda sozinho: uma instrução de fora
 * gravada neles valeria depois, numa conversa com mais poder.
 */
const ORDERS = /^(claude|agents|gemini)(\..*)?\.md$/i
/** Senhas e chaves, em arquivo ou pasta. Aqui em forma de padrão, para a busca pular também. */
const SECRETS = [
  '.env', '.env.*', '.env[-_]*', '.envrc', '*.env', '.git', '.git-credentials', '.gitconfig', '.npmrc', '.netrc', '_netrc',
  '.pgpass', '.ssh', '.aws', '.azure', '.gnupg', '.cloudflared', '.docker', '.kube', '*.pem', '*.key', '*.pfx', '*.p12',
  '*.p8', '*.ppk', '*.jks', '*.keystore', '*.kdbx', '*.gpg', 'id_rsa*', 'id_dsa*', 'id_ecdsa*', 'id_ed25519*',
  'credentials', 'credentials.json', 'service-account*.json', 'secrets.json', 'cert.pem'
]
const asRegex = (pattern: string): string =>
  pattern.replace(/[.]/g, '\\.').replace(/\*/g, '.*')
const SECRET = new RegExp(`^(${SECRETS.map(asRegex).join('|')})$`, 'i')

/** Regras para o próprio Claude Code: a busca dele pula estes arquivos (letra grande ou pequena). */
export const UNREADABLE = SECRETS.flatMap((s) => [`Read(**/${s})`, `Read(**/${s}/**)`])

/** Cria a pasta antes de o agente começar. */
export async function prepareReceived(cwd: string): Promise<void> {
  await mkdir(join(cwd, RECEIVED), { recursive: true }).catch(() => {
    throw new Error(`Não deu para criar a pasta "${RECEIVED}" no projeto. Veja se já existe um arquivo com esse nome.`)
  })
}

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
  if (!LIMITED_TOOLS.includes(tool)) return `${REFUSED}só dá para ler arquivos do projeto e escrever na pasta "${RECEIVED}".`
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
  const parts = [...relative(root, target).split(sep), ...relative(resolve(cwd), path).split(sep)]
  // O Windows ignora ponto e espaço no fim, e ":" abre o mesmo arquivo por outro nome.
  if (parts.some((part) => SECRET.test(part.replace(/:.*$/, '').replace(/[. ]+$/, '')))) {
    return `${REFUSED}este arquivo pode ter senhas ou chaves, e não pode ser lido nem escrito.`
  }
  if (tool !== 'Write' && tool !== 'Edit') return null
  // Pelo caminho de verdade: "recebidos" pode ser um atalho para outra pasta.
  if (!isInside(join(root, RECEIVED), target)) {
    return `${REFUSED}só dá para escrever dentro da pasta "${RECEIVED}" do projeto.`
  }
  for (const part of parts) {
    // "~1", ":" e ponto ou espaço no fim são outros jeitos de o Windows chegar ao mesmo arquivo.
    if (part.startsWith('.') || ORDERS.test(part) || /[:~]|[. ]$/.test(part)) {
      return `${REFUSED}este arquivo muda como outros programas agem, e não pode ser escrito.`
    }
  }
  return null
}
