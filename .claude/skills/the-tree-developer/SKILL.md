---
name: the-tree-developer
description: Contexto para desenvolver o The Tree, o app desktop (Electron + React + TypeScript, Windows) que orquestra Claude Code e Codex em vários projetos, com skills, automações e conectores. Use sempre que for criar, alterar, depurar, testar ou empacotar qualquer coisa neste repositório, mesmo uma mudança pequena de tela.
---

# Desenvolvendo no The Tree

Você já sabe programar. Aqui está o que é específico deste app: o que ele é, onde
cada coisa mora, as regras de negócio e as decisões que o dono já tomou. Antes de
mudar algo, confira no código: esta skill descreve o estado de 26/11/2026.

Detalhes que não cabem aqui:
- `references/decisoes.md`: decisões e regras de cada funcionalidade, com o porquê.
- `references/testes.md`: como abrir, dirigir e testar o app (há várias armadilhas).

## O que é o The Tree

App pessoal de Windows do Guilherme (usuário único, fala português do Brasil). Ele
cadastra pastas como **projetos** e, em cada projeto, conversa com dois agentes em
paralelo: **Claude** (Claude Code via Agent SDK) e **ChatGPT** (Codex via
`codex app-server`). O Gemini foi removido na 1.2 (decisão do dono). Por cima disso há **skills**
(instruções reutilizáveis), **automações** (fluxos de passos que rodam sozinhos num
horário), **chats rápidos** (conversas fora de projeto, no menu lateral), **anexos**
no chat, **MCP** (servidores de ferramentas cadastrados no app), **modelos de IA**
(contas do Claude e do ChatGPT), **conectores** (Gmail por SMTP, e Google Maps
e Navegador, que viram ferramentas dos agentes), **atividades** (quadro kanban por
projeto) e o app fica na **bandeja do Windows** para as automações dispararem com a
janela fechada. É distribuído como instalador NSIS.

Toda a interface, os textos, as mensagens de erro e os comentários do código são em
**português do Brasil**, escritos para um usuário leigo (sem jargão).

## Mapa do código

```
src/shared/      contrato entre processos (os dois lados importam daqui)
  types.ts         TreeApi (tudo que a interface pode chamar), tipos de projeto, conversa, skill
  agents.ts        lista de agentes, modelos e esforços oferecidos, resolveSettings()
  automation.ts    tipos de automação/passo/execução/conector + regras usadas pelos dois lados
                   (nextOccurrence, scopeAt, stepProblems, describeTrigger, limites)
  chat.ts          applyEvent(): como AgentEvent vira ChatItem (usado no main e na tela)
  timing.ts        quanto tempo a resposta vai levar: a conta (percentuais e limites, só aqui)
                   e os textos
  summary.ts       limite do resumo e como as suas edições entram na versão nova da IA
  usage.ts         medidor de uso: tipos e textos do limite
  news.ts          novidades que o CEO recebe: tipos e textos da tela
  webhook.ts       chamadas de fora: tipos, limites e textos da pausa
  theme.ts         cores da moldura da janela (espelham tokens.css; o main não lê CSS)
src/main/        processo principal (Node)
  index.ts         janela, bandeja, single-instance, início escondido, avisos do Windows
  ipc.ts           todos os ipcMain.handle; liga canais aos serviços
  tray.ts          ícone da bandeja, "iniciar com o Windows", procurar/instalar atualização
  updater.ts       atualização automática (electron-updater + Releases do GitHub)
  backup.ts        cópia da pasta de dados antes de instalar uma versão nova
  secrets.ts       segredos criptografados (safeStorage/DPAPI)
  agents/          adapter.ts (interface comum), claude.ts, codex.ts,
                   manager.ts (sessões, bypass, histórico, ajustes fixos), history.ts
                   (chats/<projeto>.json), drafts.ts (texto não enviado), summary.ts (resumo em tempo real;
                   summary-sim.ts simula a IA em desenvolvimento), activity.ts
                   (sinais e avisos de cada conversa), exchange.ts (limite de mensagens entre
                   agentes), news.ts (o relato que vai junto da mensagem do dono ao CEO), timing.ts (relógio das respostas e o
                   arquivo de tempos; timing-sim.ts simula), catalog.ts
                   (modelos de cada IA, lidos dos agentes), engines.ts (Claude Code
                   atualizado sozinho pelo npm), limited.ts (o que o agente pode numa
                   execução vinda de fora)
  automations/     engine.ts (fila, execução, aprovação, agendador), js.ts (textos e tipos),
                   isolation.ts (onde o código roda, isolado), store.ts,
                   agent-run.ts (conversa temporária de um passo)
  webhook/         chamadas de fora (S15): receiver.ts (a porta, sem importar nada do app), tunnel.ts
                   (sobe o cloudflared), store.ts, service.ts (ligar, pausar, limites)
  connectors/      store.ts (SMTP com nodemailer)
  tools/           ferramentas dos agentes vindas dos conectores: server.ts (servidor MCP
                   local, filtra por projeto), state.ts (ligados/desligados), maps.ts
                   (Places API), web.ts (o navegador: Chrome sem e com as
                   contas), web-access.ts (quem pode usar as contas), net-guard.ts (trava de
                   rede), web-tools.ts (ferramentas web_*), board.ts (ferramentas
                   "Atividades" do quadro), project.ts (agentes cuidando das abas Agentes,
                   Automações, Skills e Configurações do projeto), talk.ts (um agente lê e escreve a
                   outro), agent-tools.ts (o que cada agente recebe ao
                   iniciar: servidor do app + MCPs liberados)
  integrity/       assinatura do que dá poder: seal.ts (assina e confere), review.ts (o que o dono decide)
  mcp/             MCPs cadastrados: store.ts (mcp-servers.json + segredos), test.ts
                   ("Testar" com @modelcontextprotocol/sdk), command.ts (achar o comando)
  usage/           medidor de uso das contas: service.ts (quando ler), claude.ts e codex.ts
                   (cada consulta), state.ts (última leitura)
  accounts/        service.ts (login/status/logout de Claude e Codex pelos CLIs)
  attachments/     store.ts (cópia dos anexos, protocolo tree-attachment:// das miniaturas)
  skills/          store.ts (skills.json), prompt.ts (injeta a skill na mensagem)
  projects/        store.ts (projects.json, grupos), settings.ts (aba Configurações)
  boards/          quadro de atividades: store.ts (boards/<projeto>.json, fila de gravação,
                   limite de movimentos), rules.ts (regras das colunas ↔ automações)
  files/           service.ts (árvore/leitura dentro do projeto), watcher.ts,
                   markdown.ts (leitor .md/.mdx, pode ler fora do projeto)
src/preload/     index.ts: implementa TreeApi em window.api com ipcRenderer.invoke
src/renderer/src/
  App.tsx          seções do menu lateral, abas de projetos abertos, tela vazia
  components/      telas e componentes; automations/ tem o quadro do fluxo; summary/ desenha
                   o resumo em blocos (parse.ts lê, edits.ts grava, store.ts guarda o estado)
  components/ui/   Button, IconButton, Icon (ícones SVG desenhados à mão), Tabs
  hooks/           estado por domínio (useConversations, useProjects, useSkills,
                   useOpenProjects, useAutomations)
  design/          tokens.css, base.css, layout.css, components.css (design system)
resources/       icon.png (app/instalador), tray.png e tray@2x.png (bandeja)
```

## Como uma funcionalidade nova atravessa o app

Quase toda mudança segue o mesmo caminho:

1. Tipo e método em `src/shared/types.ts` (`TreeApi`), com comentário do que faz.
2. Serviço no main (`src/main/<domínio>/`).
3. Canal em `src/main/ipc.ts` (`'<domínio>:<ação>'`), validando o que vem da tela.
4. Ponte em `src/preload/index.ts`.
5. Hook e componentes no renderer.
6. Estilos em `design/components.css`, só com tokens.

Avisos do main para a tela usam `broadcast(canal, payload)` no ipc e `listen()` no
preload (ex.: `conversations:update`, `files:changed`, `automations:changed`,
`automations:open`). A tela nunca acessa Node nem disco diretamente.

## Onde os dados ficam

Tudo em `app.getPath('userData')`, ou seja `%APPDATA%\the-tree` (o nome vem de
`name` no package.json; `productName` fica só dentro de `build`, de propósito, para o
app instalado e o `npm run dev` compartilharem os mesmos dados):

| Arquivo | Conteúdo |
|---|---|
| `projects.json` | `{ projects, groups }` (formato antigo era só a lista; há migração) |
| `chats/<projectId>.json` | conversas do projeto, ordem, histórico, resumeId, bypass, modelo/esforço, marca de CEO, mensagens em espera |
| `drafts/<projectId>.json` | o que ainda não foi enviado em cada conversa: texto, skills e anexos da caixa |
| `limit-resume.json` | conversas que vão continuar quando o limite renovar (S22) |
| `integrity.json`, `integrity.key` | registro e chave das assinaturas do que dá poder (S21) |
| `unseen.json` | conversas com resposta ou erro que o dono ainda não viu |
| `response-times.json` | tempo das 1.000 respostas mais novas: só números e categorias, nunca texto |
| `skills.json` | skills (só o caminho) e importações de globais por projeto |
| `automations.json` | todas as automações |
| `automation-runs/<automationId>/<runId>.json` | uma execução por arquivo (até 100 por automação) |
| `webhooks.json` | chamadas de fora ligadas (só o resumo da chave), endereço e caminho do arquivo do túnel |
| `tunnel/` | configuração do túnel, escrita pelo app a cada abertura, e o número do processo |
| `connectors.json` | conectores SMTP, sem senha |
| `tool-connectors.json` | Google Maps e Navegador (sem e com as contas) ligados ou não |
| `web-browser.json` | Navegador: sites permitidos com as contas e contas vistas (só nomes de sites) |
| `browser-profile/` | perfil do Chrome com as contas (as sessões do dono; apagado em "Sair de todas as contas") |
| `mcp-servers.json` | MCPs cadastrados, sem segredos (os valores secretos ficam em `secrets.json`) |
| `project-settings/<projectId>.json` | aba Configurações: padrões de modelo/esforço e ferramentas bloqueadas |
| `boards/<projectId>.json` | quadro de atividades: colunas (com regras) e cards (com histórico e a execução da regra) |
| `secrets.json` | chave do Google Maps, senhas dos conectores e segredos dos MCPs, criptografados |
| `app-state.json` | `startupConfigured`, `trayHintShown` |
| `attachments/<uuid>/<arquivo>` | cópias dos anexos do chat |
| `copias/` | as 2 últimas cópias dos dados, feitas antes de atualizar |
| `quick-chats/` | pasta de trabalho dos agentes nos chats rápidos |

Chats rápidos são conversas do "projeto" interno `QUICK_PROJECT_ID` (`'__quick'`), em
`chats/__quick.json`; ele não existe em `projects.json`.

Na tela, `localStorage` guarda só preferências visuais: `the-tree:nav-collapsed`,
`the-tree:groups-collapsed`, `the-tree:open-projects` (abas abertas),
`the-tree:summary-sections` (seções abertas do resumo de cada conversa).

As gravações em JSON usam arquivo temporário + rename. Ao ler, `ENOENT` vira lista
vazia, mas qualquer outro erro sobe (para nunca sobrescrever um arquivo que não
conseguimos ler).

## Agentes

- Todos implementam `AgentAdapter` (`start`, `configure`, `send`, `respond`,
  `interrupt`, `stop`) e falam com a tela só por `AgentEvent`.
- **Claude**: `query()` do Agent SDK, sessão longa com fila de mensagens,
  `permissionMode: 'default'` e `canUseTool` virando pedido de autorização. Usa o
  login de `~/.claude`. Troca de modelo/esforço no meio da sessão com
  `query.setModel` e `query.applyFlagSettings({ effortLevel })`.
- **Codex**: `codex app-server` (JSON-RPC), `approvalPolicy: 'on-request'`,
  sandbox somente leitura. Modelo e esforço vão em cada `turn/start`. Usa `~/.codex`.
- **Gemini: removido na 1.2** (decisão do dono: só Claude e ChatGPT). Dados antigos
  com o Gemini ficam guardados mas não aparecem nem rodam (`isKnownAgent`); veja
  `references/decisoes.md`.
- **Modelos e esforços não são fixos** (v1.6): vêm do próprio Claude Code
  (`supportedModels`) e do Codex (`model/list`) em `agents/catalog.ts`, guardados em
  `models.json` e aplicados com `setCatalog` (`shared/agents.ts`) nos dois processos.
  O Claude Code se atualiza sozinho (`agents/engines.ts`, pelo npm), porque a lista do
  Claude vem embutida nele. Não edite a lista de `AGENTS` a cada lançamento: ela é só o
  ponto de partida. Modelo antigo (`recent: false`) continua valendo para quem usa.
  Valor salvo fora da lista volta para o padrão (`resolveSettings`).
- Uma conversa só inicia o processo do agente na primeira mensagem; depois de
  reabrir o app ela retoma pelo `resumeId`.
- **Bypass** por conversa: o manager aprova sozinho cada pedido de autorização
  (estado `'auto'`, mostrado em vermelho) e, ao ligar, aprova os pendentes. **Menos os
  cartões que só o dono responde** (`ownerOnly`): enviar a outro agente, criar com bypass,
  mudar ou apagar outro agente e automação com passo de agente, código ou e-mail, e apagar automação. As regras (S1 a S14, S18, S20 e S25)
  estão em `references/decisoes.md`, "CEO do projeto e conversa entre agentes". Não
  afrouxe nenhuma sem o dono decidir.

## Regras que valem para o app todo

- **Design system**: nenhum arquivo além de `tokens.css` tem cor, fonte, raio ou
  espaçamento escritos à mão; tudo usa `var(--...)`. Visual designer-w12 com menu lateral,
  claro/escuro por `light-dark()`. Mudou a cor de fundo base? Atualize também
  `shared/theme.ts`.
- Ícones novos são desenhados em `components/ui/Icon.tsx` (viewBox 16, traço 1.2),
  sem biblioteca.
- Textos da tela: português do Brasil, frases curtas, sem termos técnicos. Mensagens
  de erro dizem o que fazer.
- Comentários no código explicam o porquê, em português, como os existentes.
- Formatação do projeto: aspas simples, sem ponto e vírgula, 100 colunas, sem vírgula
  final. Não há `.prettierrc`: se usar prettier, passe
  `--single-quote --no-semi --print-width 100 --trailing-comma none`, senão ele
  reformata o arquivo inteiro.
- Validação: `npm run typecheck` (tsc), `npm test` (regras de segurança, contas e o teste
  da fuga) e a verificação no app rodando (veja `references/testes.md`).

## Segredos e limites que não mudam

- Chaves e senhas são digitadas pelo próprio usuário na tela, vão direto para
  `secrets.ts` e **nunca** voltam para a interface (a tela só sabe se existem).
  Você não digita chaves nem senhas reais por ele; não repita valores de segredo.
- O leitor de arquivos do projeto só acessa caminhos dentro do projeto; a única
  exceção é o leitor de `.md/.mdx`, que lê qualquer arquivo Markdown (até 2 MB).
- Skills e conectores removidos do app nunca apagam nada do disco.
- Anexos: o main só aceita caminhos dentro de `attachments/` (`isAttachment`); a CSP da
  página libera imagens só de `tree-attachment:`. Limite de 25 MB por arquivo.
- Login/logout de Claude e ChatGPT mexe na conta real do computador: não teste isso
  sem o dono pedir; teste só a leitura do status.

## Fluxo de trabalho com o dono

- Implemente, **teste no app de verdade** e só então faça commit, um por
  funcionalidade testada, com o trailer de coautoria pedido pelo ambiente.
- **Você roda dentro do The Tree do dono: nunca feche, reinicie nem peça para fechar o
  app dele** (isso derruba você junto). Teste numa **segunda instância, com pasta de
  dados própria** (`npm run teste`), ao lado da dele: a trava de instância única é por
  pasta de dados. Os detalhes estão em `references/testes.md`.
- `%APPDATA%\the-tree` é a pasta **de verdade** do dono: não escreva nela. (O AppData só é
  virtualizado quando o agente roda no Claude Desktop.) Teste com projetos de teste
  criados por você e limpe tudo no fim.
- **Quem desenvolve não publica** (decisão do dono, 23/12/2026). O trabalho de cada
  versão fica no ramo `v0.1.N` (ex.: `v0.1.7`): commits nele, nunca na `main`, e nunca
  `npm run release`. Card pronto vai para a coluna "Testes", não para "Concluído".
- **Publicar é só do agente DevOps, uma vez por versão**, com tudo junto: junta o ramo
  na `main` e roda `npm run release` (build, instalador e Release em
  `guilhermekodenvis/the-tree`, público). Push na `main` não publica: a Action
  `.github/workflows/release.yml` só roda quando alguém manda. O app instalado confere ao abrir e a cada hora, baixa sozinho e pergunta se
  pode reiniciar. `npm run dist` gera um instalador local e nunca publica.
- Quando ele pedir só para planejar ou conversar, não altere código; respeite limites
  de tamanho de resposta que ele pedir.
