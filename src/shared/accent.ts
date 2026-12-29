// Cor de destaque do Windows. O azul de fábrica é o mesmo no claro e no escuro, então não serve
// para texto: aqui saem os tons que dão leitura em cada tema. As contas são feitas sobre os
// fundos de design/tokens.css, que a tela entrega; nenhuma cor do app é repetida aqui.

type Rgb = [number, number, number]
interface Paint {
  rgb: Rgb
  alpha: number
}

/** Leitura mínima do destaque como texto, com folga sobre o 4,5 pedido. */
const READABLE = 4.8
const MINIMUM = 4.5
const WHITE: Rgb = [255, 255, 255]
const BLACK: Rgb = [0, 0, 0]

/** Fundos em que um texto de destaque pode aparecer, já no tema. */
export interface Surfaces {
  base: string
  layer: string
  card: string
  flyout: string
  /** Item escolhido de uma lista, por cima do painel ou do cartão. */
  selected: string
  /** Quanto do destaque entra no brilho do fundo (0 a 1). */
  glow: number
}

export interface AccentTones {
  accent: string
  /** Texto do botão de destaque. */
  on: string
  /** Para onde o botão escurece (ou clareia) com o mouse. */
  shade: string
  textLight: string
  textDark: string
}

/** Lê "#rrggbb" e "rgb(r g b / a)", que é como os tokens são escritos. */
export function parseColor(text: string): Paint | null {
  const hex = /^#([0-9a-f]{6})$/i.exec(text.trim())
  if (hex) {
    const n = parseInt(hex[1], 16)
    return { rgb: [n >> 16, (n >> 8) & 255, n & 255], alpha: 1 }
  }
  const rgb = /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*(?:\/\s*([\d.]+)\s*)?\)$/i.exec(text.trim())
  if (!rgb) return null
  return { rgb: [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])], alpha: Number(rgb[4] ?? 1) }
}

/** "light-dark(a, b)" separado nas duas cores. */
export function splitThemes(text: string): [string, string] | null {
  const inside = /^light-dark\(([\s\S]+)\)$/.exec(text.trim())?.[1]
  if (!inside) return null
  let depth = 0
  for (let i = 0; i < inside.length; i++) {
    if (inside[i] === '(') depth++
    else if (inside[i] === ')') depth--
    else if (inside[i] === ',' && depth === 0) return [inside.slice(0, i).trim(), inside.slice(i + 1).trim()]
  }
  return null
}

const mix = (a: Rgb, b: Rgb, amount: number): Rgb =>
  a.map((v, i) => v + (b[i] - v) * amount) as Rgb
const over = (top: Paint, below: Rgb): Rgb => mix(below, top.rgb, top.alpha)
const hex = (color: Rgb): string =>
  `#${color.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`

function luminance(color: Rgb): number {
  const [r, g, b] = color.map((v) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** Todos os fundos possíveis, com e sem o brilho no ponto mais forte. */
function backgrounds(surfaces: Surfaces, accent: Rgb): Rgb[] | null {
  const base = parseColor(surfaces.base)
  const layer = parseColor(surfaces.layer)
  const card = parseColor(surfaces.card)
  const flyout = parseColor(surfaces.flyout)
  const selected = parseColor(surfaces.selected)
  if (!base || !layer || !card || !flyout || !selected) return null
  return [base.rgb, mix(base.rgb, accent, surfaces.glow)].flatMap((ground) => {
    const panel = over(layer, ground)
    return [ground, panel, card.rgb, flyout.rgb, over(selected, panel), over(selected, card.rgb)]
  })
}

/** O destaque escurecido (ou clareado) de 2 em 2% até dar leitura em todos os fundos. */
function readable(accent: Rgb, toward: Rgb, grounds: Rgb[]): Rgb {
  for (let amount = 0; amount < 1; amount += 0.02) {
    const tone = mix(accent, toward, amount)
    if (grounds.every((ground) => contrast(tone, ground) >= READABLE)) return tone
  }
  return toward
}

/** Os tons da cor de destaque; null se alguma cor não deu para ler (fica o azul de reserva). */
export function accentTones(color: string, light: Surfaces, dark: Surfaces): AccentTones | null {
  const accent = parseColor(color)?.rgb
  if (!accent) return null
  const [onLight, onDark] = [backgrounds(light, accent), backgrounds(dark, accent)]
  if (!onLight || !onDark) return null
  const white = contrast(WHITE, accent) >= MINIMUM
  return {
    accent: hex(accent),
    on: hex(white ? WHITE : BLACK),
    // O botão se afasta do texto dele, para nunca perder leitura.
    shade: hex(white ? BLACK : WHITE),
    textLight: hex(readable(accent, BLACK, onLight)),
    textDark: hex(readable(accent, WHITE, onDark))
  }
}
