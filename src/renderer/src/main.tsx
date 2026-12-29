import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { setCatalog } from '../../shared/agents'
import { App } from './App'
import { followAccent } from './lib/accent'
import './design/index.css'

// Os menus de modelo usam a lista que o processo principal leu do Claude Code e do
// Codex; sem ela (erro), fica a lista que veio com o app.
Promise.all([
  window.api.agents
    .catalog()
    .then(setCatalog)
    .catch(() => undefined),
  followAccent()
]).finally(() => {
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <App />
      </StrictMode>
    )
  })
