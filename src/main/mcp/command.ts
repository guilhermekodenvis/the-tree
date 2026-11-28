// Acha o comando de um MCP local no computador e explica o que instalar quando ele
// não existe (usado pelo "Testar" e pelo Gemini, que pede o caminho completo).
import { existsSync } from 'node:fs'
import { delimiter, extname, isAbsolute, join } from 'node:path'

/**
 * Quanto um MCP local pode levar para iniciar (no teste e nos agentes). Pelo npx, só
 * conferir o pacote na internet leva de 25 a 35 s (medido neste computador), e mais
 * se precisar baixar.
 */
export const LOCAL_START_TIMEOUT_MS = 90_000

/** O que instalar quando o comando não existe no computador. */
const INSTALL_HINT: Record<string, string> = {
  npx: 'Instale o Node.js (nodejs.org) e tente de novo.',
  npm: 'Instale o Node.js (nodejs.org) e tente de novo.',
  node: 'Instale o Node.js (nodejs.org) e tente de novo.',
  pnpm: 'Instale o pnpm (pnpm.io) e tente de novo.',
  uvx: 'Instale o uv (docs.astral.sh/uv) e tente de novo.',
  uv: 'Instale o uv (docs.astral.sh/uv) e tente de novo.',
  bunx: 'Instale o Bun (bun.sh) e tente de novo.',
  bun: 'Instale o Bun (bun.sh) e tente de novo.',
  docker: 'Instale e abra o Docker Desktop (docker.com) e tente de novo.',
  python: 'Instale o Python (python.org) e tente de novo.',
  python3: 'Instale o Python (python.org) e tente de novo.'
}

/** Acha o comando como o Windows acharia: caminho direto ou numa pasta do PATH. */
export function findCommand(command: string): string | null {
  const exts =
    process.platform === 'win32'
      ? ['', ...(process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)]
      : ['']
  const withExts = (base: string): string[] =>
    extname(base) ? [base] : exts.map((ext) => base + ext.toLowerCase())
  if (isAbsolute(command) || /[\\/]/.test(command)) {
    return withExts(command).find((path) => existsSync(path)) ?? null
  }
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH'
  for (const dir of (process.env[pathKey] ?? '').split(delimiter).filter(Boolean)) {
    // No Windows, "npx" sem extensão é o script do Unix; o que roda é o npx.cmd.
    const candidates = withExts(join(dir, command)).filter(
      (path) => process.platform !== 'win32' || extname(path) !== ''
    )
    const found = candidates.find((path) => existsSync(path))
    if (found) return found
  }
  return null
}

export function commandNotFound(command: string): string {
  const base = command.split(/[\\/]/).pop()?.replace(/\.(exe|cmd|bat)$/i, '').toLowerCase() ?? ''
  const hint = INSTALL_HINT[base] ?? 'Instale o programa ou confira o comando e tente de novo.'
  return `O comando ${command} não foi encontrado. ${hint}`
}
