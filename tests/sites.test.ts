// D1: em "Sites com a sua conta" o dono vê a quem deu poder, em qualquer largura. Desenha as linhas com
// o CSS de verdade, no Chrome do computador. Sem Chrome instalado, é pulado.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { chromium } from 'playwright-core'

const chrome = ['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA']
  .map((name) => join(process.env[name] ?? '', 'Google', 'Chrome', 'Application', 'chrome.exe'))
  .find(existsSync)
const read = (file: string): string => readFileSync(join('src/renderer/src', file), 'utf8')
const css = ['tokens', 'base', 'layout', 'components'].map((name) => read(`design/${name}.css`)).join('\n')
const NAMES = ['painel.teste', 'ads.google.com', 'relatorios.muito-comprido.departamento.exemplo.com.br']

/** As linhas do Gatilho e as do painel da conversa, como os componentes as escrevem. */
const rows = NAMES.map(
  (name) => `<li class="web-sites__row"><span>${name}</span>
    <select class="field"><option>Ler e mexer</option></select><button class="icon-button">x</button></li>
  <li class="web-sites__row"><span>${name}</span><span class="text-caption">Ler e mexer</span>
    <button class="button">Retirar</button></li>`
).join('')

describe('D1: o nome do site à vista', { skip: chrome ? false : 'sem Chrome neste computador' }, () => {
  it('em qualquer largura, inteiro e dentro da linha', async () => {
    // Se a tela mudar de forma, este teste precisa mudar junto.
    for (const file of ['automations/WebSites.tsx', 'ConversationPanel.tsx']) {
      assert.match(read(`components/${file}`), /className="web-sites__row">\s*<span>\{site\.host\}<\/span>/, file)
    }
    const browser = await chromium.launch({ executablePath: chrome })
    try {
      const page = await browser.newPage()
      for (const width of [160, 220, 280, 340, 480, 900]) {
        await page.setContent(`<style>${css}</style><div style="width:${width}px"><ul class="web-sites__list">${rows}</ul></div>`)
        const seen = (await page.evaluate(`[...document.querySelectorAll('.web-sites__row')].map((row) => {
          const name = row.firstElementChild
          const [a, b] = [name.getBoundingClientRect(), row.getBoundingClientRect()]
          return { name: name.textContent, width: a.width, cut: name.scrollWidth > name.clientWidth + 1 && getComputedStyle(name).display !== 'inline', out: a.right > b.right + 1 }
        })`)) as { name: string; width: number; cut: boolean; out: boolean }[]
        assert.equal(seen.length, NAMES.length * 2)
        for (const s of seen) assert.ok(s.width >= 60 && !s.cut && !s.out, `${width}px ${JSON.stringify(s)}`)
      }
    } finally {
      await browser.close()
    }
  })
})
