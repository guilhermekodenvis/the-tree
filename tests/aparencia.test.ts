// O visual: leitura das cores com qualquer cor de destaque do Windows, e os valores num lugar só.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { accentTones, contrast, parseColor, splitThemes, type Surfaces } from '../src/shared/accent'
import { TITLEBAR_HEIGHT, windowChrome } from '../src/shared/theme'

const read = (file: string): string => readFileSync(new URL(`../src/renderer/src/${file}`, import.meta.url), 'utf8')
const css = read('design/tokens.css')
const raw = (name: string): string => new RegExp(`^  ${name}:\\s*([^;]+);`, 'm').exec(css)?.[1] ?? ''
const both = (name: string): [string, string] => {
  const pair = splitThemes(raw(name))
  assert.ok(pair, name)
  return pair
}

const GLOW = [0.06, 0.03]
const surfaces = (theme: 0 | 1): Surfaces => ({
  base: both('--color-bg-base')[theme],
  layer: both('--color-bg-layer')[theme],
  card: both('--color-bg-card')[theme],
  flyout: both('--color-bg-flyout')[theme],
  selected: both('--color-subtle-hover')[theme],
  glow: GLOW[theme]
})

type Rgb = [number, number, number]
const rgb = (color: string): Rgb => parseColor(color)!.rgb
const over = (top: string, below: Rgb): Rgb => {
  const { rgb: c, alpha } = parseColor(top)!
  return below.map((v, i) => v + (c[i] - v) * alpha) as Rgb
}

/** Fundos em que um texto aparece, com o brilho no ponto mais forte. */
function grounds(theme: 0 | 1, accent: string): Rgb[] {
  const s = surfaces(theme)
  const glow = rgb(s.base).map((v, i) => v + (rgb(accent)[i] - v) * s.glow) as Rgb
  return [rgb(s.base), glow].flatMap((g) => {
    const panel = over(s.layer, g)
    return [g, panel, rgb(s.card), rgb(s.flyout), over(s.selected, panel), over(s.selected, rgb(s.card))]
  })
}

const COLORS = { padrão: '#0067c0', amarelo: '#ffb900', vermelho: '#e81123', turquesa: '#00b7c3', preto: '#000000', branco: '#ffffff' }

describe('Visual', () => {
  for (const [name, color] of Object.entries(COLORS)) {
    it(`com o destaque ${name}, tudo se lê no claro e no escuro`, () => {
      const tones = accentTones(color, surfaces(0), surfaces(1))
      assert.ok(tones)
      assert.ok(contrast(rgb(tones.on), rgb(tones.accent)) >= 4.5, 'texto do botão')
      for (const theme of [0, 1] as const) {
        const min = (text: string): number =>
          Math.min(...grounds(theme, color).map((g) => contrast(rgb(text), g)))
        assert.ok(min([tones.textLight, tones.textDark][theme]) >= 4.7, 'destaque como texto')
        for (const token of ['text-primary', 'text-secondary', 'text-tertiary', 'danger', 'success', 'warning', 'agent-claude', 'agent-codex', 'logic']) {
          const value = min(both(`--color-${token}`)[theme])
          assert.ok(value >= 4.5, `${token} no ${['claro', 'escuro'][theme]}: ${value.toFixed(2)}`)
        }
      }
    })
  }

  it('a cor que não deu para ler fica de fora, e vale a reserva', () => {
    assert.equal(accentTones('azul', surfaces(0), surfaces(1)), null)
    assert.equal(parseColor('light-dark(#fff, #000)'), null)
  })

  it('a moldura da janela e o brilho repetem os tokens', () => {
    assert.deepEqual([windowChrome.light.background, windowChrome.dark.background], both('--color-bg-base'))
    assert.equal(raw('--size-titlebar'), `${TITLEBAR_HEIGHT}px`)
    assert.match(read('lib/accent.ts'), /light: 0\.06, dark: 0\.03/)
    assert.match(raw('--color-glow').replace(/\s+/g, ' '), /6%.*3%/)
  })

  it('cor escrita à mão só em tokens.css, e todo token usado existe', () => {
    for (const file of ['design/components.css', 'design/layout.css', 'design/base.css']) {
      const text = read(file).replace(/\/\*[\s\S]*?\*\//g, '')
      assert.deepEqual(text.match(/#[0-9a-f]{3,8}\b|\brgba?\(/gi) ?? [], [], file)
      const used = [...text.matchAll(/var\((--(?:color|radius|space|size|shadow|text|leading|weight|motion|font)-[\w-]+)\)/g)]
      for (const [, name] of used) assert.ok(raw(name), `${file}: ${name} não existe`)
    }
  })
})
