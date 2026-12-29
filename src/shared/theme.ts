// Cores da moldura da janela (barra de título e botões do Windows).
// O processo principal não lê CSS, então estes valores espelham
// --color-bg-base e --size-titlebar de src/renderer/src/design/tokens.css.

export const TITLEBAR_HEIGHT = 48

export const windowChrome = {
  light: { background: '#e9ecf3', symbol: '#1a1b20' },
  dark: { background: '#1b1c22', symbol: '#f2f3f7' }
} as const
