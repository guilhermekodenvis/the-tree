// Onde as automações e as execuções ficam no disco (pasta de dados do app):
// - automations.json: todas as automações, de todos os projetos;
// - automation-runs/<automação>/<execução>.json: uma execução por arquivo.
// Só as últimas MAX_RUNS execuções de cada automação são guardadas.
import { app } from 'electron'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { cleanSites, type Automation, type AutomationRun } from '../../shared/automation'
import { powerKey } from '../../shared/integrity'
import { closeAll, forget, openAll, type Power } from '../integrity/seal'

const MAX_RUNS = 100
/** Chamadas de fora têm a conta delas: nunca apagam o histórico das outras (S15). */
const isOutside = (run: AutomationRun): boolean => run.trigger === 'webhook'

let automations: Automation[] | null = null
/** Execuções já lidas, por automação. */
const runs = new Map<string, Map<string, AutomationRun>>()

const root = (): string => app.getPath('userData')
const automationsFile = (): string => join(root(), 'automations.json')
const runsDir = (automationId: string): string => join(root(), 'automation-runs', automationId)

/** Última gravação de cada arquivo: a seguinte espera, porque as duas usam o mesmo .tmp. */
const writing = new Map<string, Promise<void>>()

async function writeJson(file: string, data: unknown): Promise<void> {
  const before = writing.get(file)
  const mine = (async () => {
    await before?.catch(() => undefined)
    await mkdir(dirname(file), { recursive: true })
    const temp = `${file}.tmp`
    await writeFile(temp, JSON.stringify(data), 'utf8')
    await rename(temp, file)
  })()
  writing.set(file, mine)
  try {
    await mine
  } finally {
    if (writing.get(file) === mine) writing.delete(file)
  }
}

/** O que dá poder (S21). Quando disparou pela última vez não dá: muda sozinho a cada horário. */
const powersOf = (a: Automation): Power[] => [
  {
    key: powerKey.one('automation', a.id),
    kind: 'automation',
    value: {
      projectId: a.projectId,
      name: a.name,
      enabled: a.enabled,
      trigger: a.trigger,
      whenMissed: a.whenMissed,
      steps: a.steps
    },
    projectId: a.projectId,
    name: a.name
  },
  {
    key: powerKey.one('sites', a.id),
    kind: 'sites',
    value: a.webSites?.length ? { sites: a.webSites, seal: a.webSeal ?? null } : null,
    projectId: a.projectId,
    name: a.name
  }
]

/** Uma execução dá poder enquanto espera: o que ela vai rodar está no arquivo dela. */
const runPowers = (run: AutomationRun): Power[] => [
  {
    key: powerKey.run(run.automationId, run.id),
    kind: 'run',
    value:
      run.status === 'waiting' || run.status === 'queued'
        ? {
            automationId: run.automationId,
            projectId: run.projectId,
            steps: run.steps,
            vars: run.vars,
            guidance: run.guidance,
            foreignCard: run.foreignCard,
            cardId: run.cardId,
            approval: run.approval,
            resume: run.resume,
            // Sem isto, trocar a origem no arquivo tiraria os limites do agente.
            ...(isOutside(run) ? { trigger: run.trigger, outside: run.outside } : {})
          }
        : null,
    projectId: run.projectId,
    name: run.automationName
  }
]

export async function powerOf(key: string): Promise<Power | undefined> {
  const [kind, id, runId] = key.split(':')
  if (kind === 'run') {
    const run = (await loadRuns(id)).get(runId)
    return run && runPowers(run)[0]
  }
  const found = (await loadAutomations()).find((a) => a.id === id)
  return found && powersOf(found).find((p) => p.key === key)
}

export async function loadAutomations(): Promise<Automation[]> {
  if (automations) return automations
  try {
    const parsed = JSON.parse(await readFile(automationsFile(), 'utf8')) as unknown
    automations = openAll(Array.isArray(parsed) ? (parsed as Automation[]) : [], powersOf)
    for (const a of automations) if (a.webSites) a.webSites = cleanSites(a.webSites)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    automations = []
  }
  return automations
}

export async function saveAutomations(list: Automation[]): Promise<void> {
  const { items, done } = closeAll(list, powersOf)
  await writeJson(automationsFile(), items)
  automations = list
  done()
}

export async function loadRuns(automationId: string): Promise<Map<string, AutomationRun>> {
  const cached = runs.get(automationId)
  if (cached) return cached
  const map = new Map<string, AutomationRun>()
  const names = await readdir(runsDir(automationId)).catch(() => [] as string[])
  for (const name of names) {
    if (!name.endsWith('.json')) continue
    try {
      const saved = JSON.parse(await readFile(join(runsDir(automationId), name), 'utf8')) as AutomationRun
      const [run] = openAll([saved], runPowers)
      map.set(run.id, run)
    } catch {
      // Arquivo pela metade (app fechado no meio da gravação): ignora.
    }
  }
  runs.set(automationId, map)
  return map
}

/** Grava uma execução (e apaga as mais antigas além do limite). */
export async function saveRun(run: AutomationRun): Promise<void> {
  const map = await loadRuns(run.automationId)
  map.set(run.id, run)
  const { items, done } = closeAll([run], runPowers)
  await writeJson(join(runsDir(run.automationId), `${run.id}.json`), items[0])
  done()
  const kin = [...map.values()].filter((r) => isOutside(r) === isOutside(run))
  if (kin.length > MAX_RUNS) {
    const old = kin
      .filter((r) => r.status !== 'running' && r.status !== 'waiting' && r.status !== 'queued')
      .sort((a, b) => a.createdAt - b.createdAt)
      .slice(0, kin.length - MAX_RUNS)
    for (const r of old) {
      map.delete(r.id)
      await rm(join(runsDir(run.automationId), `${r.id}.json`), { force: true })
    }
  }
}

/** Apaga todas as execuções de uma automação. */
export async function removeRuns(automationId: string): Promise<void> {
  runs.delete(automationId)
  await rm(runsDir(automationId), { recursive: true, force: true })
  forget(automationId)
}
