// Cor de destaque do Windows (Configurações > Personalização > Cores), para a tela usar.
import { systemPreferences } from 'electron'

/** "#rrggbb"; null se o Windows não informa. */
const toHex = (raw: string): string | null =>
  /^[0-9a-f]{6}/i.test(raw) ? `#${raw.slice(0, 6).toLowerCase()}` : null

export function accentColor(): string | null {
  try {
    return toHex(systemPreferences.getAccentColor())
  } catch {
    return null
  }
}

export function watchAccent(changed: (color: string | null) => void): void {
  systemPreferences.on('accent-color-changed', (_event, color) => changed(toHex(color)))
}
