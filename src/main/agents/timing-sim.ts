// Simulação dos tempos das respostas, só em desenvolvimento e só numa pasta de dados de
// teste (--user-data-dir): nunca toca nos tempos de verdade.
//
//   --simular-tempos=C:/pasta/tempos.json   histórico inicial, do mais antigo ao mais novo:
//       [{ "conversa": "Ana", "projeto": "Alfa", "ia": "claude", "modelo": "atual",
//          "esforco": "atual", "minutos": 4.5, "previsto": [3, 10] }]
//     "conversa": "outra" = de nenhuma conversa aberta. "atual" = o modelo ou o esforço que
//     a conversa usa agora. "previsto" é opcional; [null, 15] = "até 15 min".
//   --simular-relogio=60                    cada segundo conta como 60
//   --simular-falha-tempos=ler | gravar     o arquivo de tempos falha
//
// Os dados passam pela mesma conta do app: a simulação não escolhe o que a tela diz.
import { app } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveSettings } from '../../shared/agents'
import { isHit, type AnswerTime } from '../../shared/timing'
import type { AgentId } from '../../shared/types'
import * as projects from '../projects/store'
import * as history from './history'

interface SimulatedTime {
  conversa?: string
  projeto?: string
  ia?: AgentId
  modelo?: string | null
  esforco?: string | null
  minutos: number
  previsto?: [number | null, number]
}

export interface TimingSimulation {
  speed: number
  fail: 'ler' | 'gravar' | null
  times?: () => Promise<AnswerTime[]>
}

function option(name: string): string | undefined {
  const start = `--simular-${name}=`
  return process.argv.find((arg) => arg.startsWith(start))?.slice(start.length)
}

export function timingSimulation(): TimingSimulation | null {
  const owner = join(app.getPath('appData'), app.getName())
  if (app.isPackaged || app.getPath('userData') === owner) return null
  const list = option('tempos')
  const clock = option('relogio')
  const fail = option('falha-tempos')
  if (!list && !clock && !fail) return null
  return {
    speed: Number(clock) > 0 ? Number(clock) : 1,
    fail: fail === 'ler' || fail === 'gravar' ? fail : null,
    ...(list ? { times: () => read(list) } : {})
  }
}

async function read(path: string): Promise<AnswerTime[]> {
  const list = JSON.parse(await readFile(path, 'utf8')) as SimulatedTime[]
  const { projects: all } = await projects.list()
  return Promise.all(
    list.map(async (item, index) => {
      const project = all.find((p) => p.name === item.projeto)
      const found = project
        ? (await history.load(project.id)).conversations.find((c) => c.name === item.conversa)
        : undefined
      const agent = item.ia ?? found?.agent ?? 'claude'
      const now = resolveSettings(agent, found?.settings)
      const pick = (value: string | null | undefined, current: string | null): string | null =>
        value === undefined || value === 'atual' ? current : value
      const range = item.previsto ? { from: item.previsto[0], to: item.previsto[1] } : null
      return {
        conversation: found?.id ?? 'outra',
        agent,
        model: pick(item.modelo, now.model),
        effort: pick(item.esforco, now.effort),
        chars: 0,
        endedAt: Date.now() - (list.length - index) * 60_000,
        seconds: item.minutos * 60,
        from: range?.from ?? null,
        to: range?.to ?? null,
        hit: range ? isHit(range, Math.floor(item.minutos)) : null
      }
    })
  )
}
