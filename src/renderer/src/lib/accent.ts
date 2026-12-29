// Põe a cor de destaque do Windows nos tokens e acompanha a troca com o app aberto.
// Sem ela (ou com uma que não deu para ler), valem as reservas de design/tokens.css.
import { accentTones, splitThemes, type Surfaces } from '../../../shared/accent'

/** Força do brilho do fundo em cada tema: igual a --color-glow em tokens.css. */
const GLOW = { light: 0.06, dark: 0.03 }

function surfaces(theme: 'light' | 'dark'): Surfaces {
  const style = getComputedStyle(document.documentElement)
  const token = (name: string): string =>
    splitThemes(style.getPropertyValue(name))?.[theme === 'light' ? 0 : 1] ?? ''
  return {
    base: token('--color-bg-base'),
    layer: token('--color-bg-layer'),
    card: token('--color-bg-card'),
    flyout: token('--color-bg-flyout'),
    selected: token('--color-subtle-hover'),
    glow: GLOW[theme]
  }
}

function apply(color: string | null): void {
  const { style } = document.documentElement
  const tones = color ? accentTones(color, surfaces('light'), surfaces('dark')) : null
  const values = {
    '--windows-accent': tones?.accent,
    '--windows-on-accent': tones?.on,
    '--windows-accent-shade': tones?.shade,
    '--windows-accent-text-light': tones?.textLight,
    '--windows-accent-text-dark': tones?.textDark
  }
  for (const [name, value] of Object.entries(values)) {
    if (value) style.setProperty(name, value)
    else style.removeProperty(name)
  }
}

/** Resolve quando a primeira cor já está na tela, para ela não piscar em azul. */
export async function followAccent(): Promise<void> {
  window.api.system.onAccent(apply)
  await window.api.system.accent().then(apply, () => undefined)
}
