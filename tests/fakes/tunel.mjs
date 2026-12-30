// No lugar do cloudflared: guarda como foi chamado, diz que conectou e fica de pé. Não abre rede.
// Também serve ao simulador do app (test-sims.ts).
import { readFileSync, writeFileSync } from 'node:fs'
const config = process.argv[process.argv.indexOf('--config') + 1]
writeFileSync(
  `${config}.chamada.json`,
  JSON.stringify({ args: process.argv.slice(2), config: readFileSync(config, 'utf8'), tunnelEnv: Object.keys(process.env).filter((k) => /^TUNNEL_/i.test(k)) })
)
console.error('INF Registered tunnel connection connIndex=0 location=teste')
setInterval(() => undefined, 1000)
