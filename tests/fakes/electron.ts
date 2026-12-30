// O Electron que os testes veem: a pasta de dados é temporária e o resto não faz nada.
const nothing = (): undefined => undefined
export const app = {
  isPackaged: false,
  getPath: (): string => process.env.THE_TREE_TEST_DATA ?? '',
  getAppPath: () => process.cwd(),
  getName: () => 'the-tree-npm-test',
  getVersion: () => '0.0.0',
  on: nothing,
  commandLine: { hasSwitch: () => false }
}
export const powerMonitor = { on: nothing }
export const shell = { openExternal: nothing, openPath: nothing }
export const nativeTheme = { shouldUseDarkColors: false }
export const net = { fetch: nothing }
export const protocol = { handle: nothing, registerSchemesAsPrivileged: nothing }
export const session = { fromPartition: nothing }
/** Cofre de mentira: só troca a ordem. Desligado, salvo no teste que precisa dele. */
export const safeStorage = {
  on: false,
  isEncryptionAvailable: (): boolean => safeStorage.on,
  encryptString: (text: string): Buffer => Buffer.from(text, 'utf8').reverse(),
  decryptString: (data: Buffer): string => Buffer.from(data).reverse().toString('utf8')
}
// Sem página de verdade: o isolamento do código (S20) não abre nos testes sem Electron.
export class WebContentsView {}
export class BrowserWindow {
  static getAllWindows = (): BrowserWindow[] => []
  static getFocusedWindow = (): null => null
}
export class Notification {
  static isSupported = (): boolean => false
}
