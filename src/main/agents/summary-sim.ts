// Simulação da IA do resumo, só em desenvolvimento, para provocar na hora certa o que na
// vida real seria sorte: demora, erro, limite de uso, falha ao gravar.
//
//   --simular-resumo=C:/pasta/simulacao.json
//
// O arquivo é lido de novo a cada chamada, então dá para trocá-lo com o app aberto:
//   { "texto": "resumo que a IA devolve", "espera": 20, "resultado": "ok" | "erro" | "limite",
//     "renovaEm": 45, "falhaAoGravar": false, "real": false, "esforco": "low" }
// Com "real", quem responde é o Claude de verdade, no esforço pedido (para medir o gasto).
// Cada chamada vai para "<arquivo>.log", uma por linha, com o pedido enviado.
import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { appendFile } from 'node:fs/promises'

const ARG = '--simular-resumo='

export interface SummarySimulation {
  texto?: string
  /** Segundos até responder. */
  espera?: number
  resultado?: 'ok' | 'erro' | 'limite'
  /** Minutos até o limite renovar; ausente = hora desconhecida. */
  renovaEm?: number
  falhaAoGravar?: boolean
  real?: boolean
  esforco?: 'low' | 'medium'
}

const path = (): string | undefined =>
  app.isPackaged ? undefined : process.argv.find((a) => a.startsWith(ARG))?.slice(ARG.length)

export function summarySimulation(): SummarySimulation | null {
  const file = path()
  if (!file) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as SummarySimulation
  } catch (err) {
    console.error('Simulação do resumo não lida:', err)
    return {}
  }
}

export async function logSummaryCall(call: Record<string, unknown>): Promise<void> {
  const file = path()
  if (file) await appendFile(`${file}.log`, `${JSON.stringify(call)}\n`, 'utf8')
}
