// Atualização automática do app instalado.
//
// Cada push na main gera, no GitHub Actions, um instalador com versão nova e o
// publica numa Release do repositório (ver .github/workflows/release.yml). Aqui o
// app confere se há versão nova ao abrir e a cada hora (ele fica dias aberto na
// bandeja), baixa em segundo plano e pergunta se pode reiniciar. Se você não
// reiniciar, a versão nova é instalada sozinha quando o app fechar.
//
// No modo de desenvolvimento (npm run dev) nada disso roda. Para conferir a faixa, abra a
// instância de teste com --simular-atualizacao=<versão>: ela aparece como se a versão já
// estivesse baixada. "Reiniciar agora" guarda a cópia dos dados e só reabre o app.
//
// Antes de instalar, por qualquer caminho, os dados são copiados (ver backup.ts). Sem a
// cópia, a versão nova não entra: só o dono, na faixa e com o risco escrito, instala sem ela, e
// só aquela vez. Fechar o app nunca instala sem cópia.
import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateState } from '../shared/types'
import { onWorking } from './agents/working'
import { backupData, rememberFailure, takeFailure, whyFailed } from './backup'

const CHECK_EVERY_MS = 60 * 60 * 1000

const SIMULATE_ARG = '--simular-atualizacao='

let state: UpdateState = {
  current: app.getVersion(),
  status: 'idle',
  version: null,
  error: null,
  working: 0,
  saving: false,
  backupFailed: null
}
/** "Reiniciar agora": instala e abre de novo. Sem ele, instala ao fechar e fica fechado. */
let restart = false
/** "Atualizar mesmo assim": o dono leu o risco e mandou. Vale só para este fechamento. */
let withoutBackup = false
let notify: (state: UpdateState) => void = () => undefined

function set(change: Partial<UpdateState>): void {
  state = { ...state, ...change }
  notify(state)
}

export function updateState(): UpdateState {
  return state
}

/** Liga o atualizador. `onChange` avisa a tela; `onReady` mostra o aviso do Windows. */
export function startUpdater(hooks: {
  onChange(state: UpdateState): void
  onReady(version: string): void
}): void {
  notify = hooks.onChange
  void takeFailure().then((backupFailed) => backupFailed && set({ backupFailed }))
  onWorking((working) => set({ working }))
  if (!app.isPackaged) {
    const simulated = process.argv.find((arg) => arg.startsWith(SIMULATE_ARG))
    set(
      simulated
        ? { status: 'ready', version: simulated.slice(SIMULATE_ARG.length) }
        : { status: 'dev' }
    )
    return
  }

  autoUpdater.autoDownload = true
  // Sem reiniciar na hora, a atualização entra quando o app fechar.
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('checking-for-update', () => set({ status: 'checking', error: null }))
  autoUpdater.on('update-not-available', () => set({ status: 'latest' }))
  autoUpdater.on('update-available', (info) => set({ status: 'downloading', version: info.version }))
  autoUpdater.on('update-downloaded', (info) => {
    set({ status: 'ready', version: info.version })
    hooks.onReady(info.version)
  })
  autoUpdater.on('error', (err) => {
    // Sem internet ou GitHub fora do ar: tenta de novo na próxima conferência.
    set({ status: 'error', error: err?.message ?? String(err) })
  })

  void checkNow()
  setInterval(() => void checkNow(), CHECK_EVERY_MS)
}

/** Confere agora (também pelo menu do ícone da bandeja). */
export async function checkNow(): Promise<void> {
  if (!app.isPackaged || state.status === 'downloading' || state.status === 'ready') return
  try {
    await autoUpdater.checkForUpdates()
  } catch (err) {
    set({ status: 'error', error: (err as Error).message })
  }
}

/** Fecha e instala a versão baixada (ver `finishQuit`); o app abre de novo sozinho. */
export function installNow(skipBackup = false): void {
  if (state.status !== 'ready' || restart) return
  restart = true
  // Sem ter falhado antes, não há por que pular: a tela só oferece depois da falha.
  withoutBackup = skipBackup && state.backupFailed !== null
  set({ saving: !withoutBackup })
  app.quit()
}

/**
 * Fim do app, com os agentes parados e tudo gravado. Havendo versão nova, guarda a cópia dos
 * dados e só então deixa instalar. `onBackupFailed`: fechou sem instalar.
 */
export async function finishQuit(onBackupFailed: () => void): Promise<void> {
  if (state.status !== 'ready') return app.quit()
  const args = process.argv.slice(1)
  try {
    if (!withoutBackup) await backupData()
  } catch (err) {
    console.error('Falha ao guardar a cópia dos dados; a versão nova não foi instalada:', err)
    autoUpdater.autoInstallOnAppQuit = false
    await rememberFailure(await whyFailed(err))
    if (restart) app.relaunch({ args })
    else onBackupFailed()
    return app.quit()
  }
  // Fora do app instalado, a versão pronta é só simulada: apenas reabre.
  if (!app.isPackaged) {
    if (restart) app.relaunch({ args })
    return app.quit()
  }
  // Sem "Reiniciar agora", quem instala é o próprio atualizador, quando o app termina.
  if (restart) autoUpdater.quitAndInstall(true, true)
  else app.quit()
}
