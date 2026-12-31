# Como testar o The Tree

São dois passos antes de cada commit: `npm run typecheck` e `npm test` passando, e a
funcionalidade verificada no app rodando, nos temas claro e escuro.

## Testes automáticos

`npm test` roda tudo com o executor do próprio Node (nenhum pacote a mais). Quase tudo leva segundos; o
teste da fuga (S20), que abre o Electron de verdade sem janela, leva um minuto e meio, ou bem mais com o
computador ocupado. `npm run teste:fuga` roda só ele e mostra a tabela, antes e depois.

- Ficam em `tests/*.test.ts`. `tests/setup.mjs` troca só o que não existe fora do app: o Electron,
  os dois agentes e o medidor de uso (`tests/fakes`). O resto é o código de verdade, com os dados
  numa pasta temporária que some no fim. Nada gasta limite nem toca nos dados do dono.
- `tests/world.ts` monta um projeto com agentes de mentira: `call` chama uma ferramenta como o agente
  faria, `asks` faz o dono responder ao cartão, `ownerSays` é o dono escrevendo.
- Cobrem as regras S1 a S14, S18, S20 e S25 (ler, enviar, criar, mudar, apagar, limite de 10, citação, automações), a
  fila de mensagens, a estimativa de tempo, o medidor e a leitura e edição do resumo.
- `tests/limitado.test.ts` abre o Claude Code **de verdade** (o que vem com o app), com um servidor local no lugar da
  IA: confere que ele obedece à trava das chamadas de fora. Não usa conta nem internet.
- Mudou ou criou uma regra de segurança? O teste dela vai no mesmo commit. Confira que ele acusa:
  desfaça a regra no código por um instante e veja o teste falhar.
- Um módulo que o Node não abre (tela, `.tsx`) não se testa aqui: separe a conta numa função pura.

## Antes de abrir

**Os agentes rodam dentro do The Tree do dono: nunca encerre nem peça para fechar o app
dele** (`The Tree.exe`), porque isso derruba você junto. Teste numa **segunda instância,
com pasta de dados própria**, ao lado da dele. A trava de instância única é por pasta de
dados, então as duas convivem.

1. Abra em segundo plano, na raiz do projeto: `npm run teste`. Os dados ficam em
   `%TEMP%\the-tree-teste` e a depuração na porta 9222. O comando recusa a pasta do dono e uma
   porta ocupada, e não passa adiante as variáveis de conta de quem o chamou (dentro de um agente,
   elas fariam a instância usar a conta errada).
2. Opções, depois de `--`: `--dados=C:/pasta`, `--porta=9223`, `--sem-watch` (editar `src/main` não
   reinicia o app no meio do teste) e `--conta=NOME=valor` (variável de conta de mentira, pode
   repetir). As outras vão para o app: `npm run teste -- --sem-watch --inspect=9233`.
3. A porta leva até uns 30 s para responder. Antes de mexer em algo, confirme que é a
   instância de teste: na primeira vez, `window.api.projects.list()` vem sem projetos. Se
   aparecerem projetos do dono, pare.

Os dados de teste continuam lá entre uma abertura e outra (e quando o modo watch reinicia o app).
**Nunca abra com `npm run dev`**: sem a pasta própria, ele usa a do dono (`%APPDATA%\the-tree`).

A pasta separada isola só os dados do The Tree. Continuam sendo os de verdade: o login e os
registros dos agentes (`~/.claude`, `~/.codex`), o limite de uso das assinaturas e qualquer
pasta que você cadastrar como projeto. Use pastas de teste e poucas mensagens.

Para encerrar **só** a instância de teste (PowerShell):

```powershell
Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object { $_.CommandLine -match 'the-tree-teste' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
```

Nunca encerre todos os `electron.exe`: o dono tem outros apps em Electron abertos.

## Dirigindo o app

- Conecte no Chrome DevTools Protocol em `http://127.0.0.1:9222/json` e use
  `Runtime.evaluate` (com `awaitPromise`) para chamar `window.api.*` e mexer na tela,
  e `Page.captureScreenshot` com `Emulation.setEmulatedMedia` (prefers-color-scheme)
  para ver claro e escuro.
- Crie dados pela API (`projects.add`, `automations.create/save`, `connectors.save`...)
  e depois **recarregue a página**: os hooks só leem a lista ao montar.
- Depois de recarregar, espere uns 2 s antes de clicar; cliques cedo demais pegam a
  tela ainda vazia.
- Passe caminhos com `/` nos `eval`, ou monte `\` com `String.fromCharCode(92)`:
  barras invertidas se perdem no repasse de argumentos do Windows.
- Para verificar modelo e esforço usados de verdade, leia os registros dos agentes:
  `~/.claude/projects/<cwd-escapado>/*.jsonl` (`message.model`) e
  `~/.codex/sessions/AAAA/MM/DD/rollout-*.jsonl` (`turn_context`).
- Para testar e-mail sem conta real, suba um servidor SMTP de mentira em
  `127.0.0.1:2525` (aceita tudo e anota os destinatários) e crie um conector apontando
  para ele com uma senha de teste.

## Armadilhas conhecidas

- `npm run dev` está em modo watch: **editar arquivos de `src/main` reinicia o app**
  (e derruba o teste em andamento, inclusive agendamentos). Às vezes a porta 9222
  fica presa e a nova instância sobe sem depuração: encerre e abra de novo.
- `window.close()` pela página destrói a janela sem passar pelo X. Para testar o X,
  use `Process.CloseMainWindow()` no PowerShell (manda WM_CLOSE) e confira que o
  processo continua vivo e `MainWindowHandle` virou 0. Abrir de novo com a **mesma** pasta
  de dados (`node_modules/electron/dist/electron.exe . --user-data-dir=<pasta de teste>` na
  raiz) traz a janela de volta; sem a opção, quem aparece é a janela do dono.
- A janela de teste costuma ficar coberta (`document.visibilityState === 'hidden'`):
  o Chromium não desenha quadros, então `ResizeObserver` e `requestAnimationFrame` não
  disparam. Não conclua que um efeito visual falhou só por isso.
- O AppData só é virtualizado quando o agente roda no Claude Desktop. Rodando dentro do The
  Tree, `%APPDATA%\the-tree` é a pasta **de verdade** do dono: não escreva nela. O registro
  HKCU é sempre o de verdade.
- Rodar o app empacotado (`dist/win-unpacked`), também só com `--user-data-dir`, liga o
  "iniciar com o Windows" apontando para a pasta de build, por cima da entrada do app do
  dono (`com.thetree.app` em `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`).
  Anote o valor antes e **devolva o mesmo valor** depois do teste; não apague a entrada.
- Para ver a **faixa de atualização** (só aparece no app instalado), abra a instância de
  teste com mais uma opção depois do `--`: `--simular-atualizacao=0.1.7`. Vale só
  em desenvolvimento. "Reiniciar agora" faz a cópia dos dados de verdade (em `copias/` da pasta de
  teste) e reabre o app sem instalar; fora do `npm run teste` a tela reaberta fica vazia. Para ver a
  cópia falhar, ponha um arquivo chamado `copias` no lugar da pasta; ou escreva
  `{"space":true,"missingGb":2}` em `<dados>/copia-falhou.json` antes de abrir, para ver a faixa da falha.
- **Contas de mentira no navegador**: `npm run teste -- --simular-contas`. Ligue o Navegador em Conectores e
  clique em "Abrir para entrar nas contas": abre `contas.teste`, onde "Entrar" já entra, sem senha. Feche a
  janela e peça a um agente `http://painel.teste` com as contas; os cartões são os de verdade. "Publicar"
  serve para o cartão de mexer e `outro.teste` para sair do site aprovado. Nunca existe no app instalado
  (`tools/web-sim.ts`).
- **Agentes de mentira**: `npm run teste -- --simular-agentes`. Claude e ChatGPT respondem um texto curto, sem
  gastar limite. Palavras na mensagem mandam no resto: `@@limite@@` (acaba e renova em 1 minuto),
  `@@limite-sem-hora@@`, `@@limite-sempre@@`, `@@compactar@@`, `@@trabalhar:20@@`, `@@pedir@@`,
  `@@usar:agent_send {"agent_id":"Ana","message":"oi"}@@` (chama a ferramenta de verdade; os cartões aparecem). O que cada um
  recebeu, com o tamanho, fica em `<dados>/recebido.jsonl`. O estúdio de skills responde `<dados>/estudio.txt`. Nunca existe no app instalado (`src/main/test-sims.ts`).
- **Chamadas de fora sem internet**: `npm run teste -- --simular-tunel --simular-agentes`. Um programa de mentira faz o
  papel do cloudflared. Em Conectores, use um endereço inventado (`chamadas.exemplo.com.br`) e um arquivo vazio com
  nome de número de túnel (`00000000-0000-4000-8000-000000000000.json`). A porta está em `<dados>/tunnel/config.yml`.
  Chame com `curl -X POST http://127.0.0.1:<porta>/chamada/<código> -H "Host: <endereço>" -H "Authorization: Bearer
  <chave>" --data "oi"`: responde "recebido". Sem o `Host` certo é 404, de propósito. Nunca existe no app instalado.
- **Relógio adiantado**: com `--simular-adiantar`, escreva as horas em `<dados>/adiantar.txt` (49 vence uma
  aprovação de 2 dias; vazio volta). Só adianta: voltar o relógio deixa coisas gravadas no futuro.
- Para ver o **medidor de uso** em outros estados sem gastar o limite:
  `--simular-uso=claude:86:65,codex:100:42` (percentual e minutos para renovar), ou
  `sem-dado`, `carregando` e `desconectada` no lugar dos números. Só em desenvolvimento.
- Para provocar a **IA do resumo** na hora certa: `--simular-resumo=C:/pasta/sim.json` (o
  formato está em `agents/summary-sim.ts`: texto, espera, erro, limite, falha ao gravar). O
  arquivo é lido a cada chamada, e cada uma vai para `sim.json.log` com o pedido enviado e
  os tokens. Só em desenvolvimento.
- Para ver a **estimativa de tempo** sem esperar: `--simular-tempos=C:/pasta/tempos.json` (o
  histórico; formato em `agents/timing-sim.ts`), `--simular-relogio=60` (cada segundo conta
  como um minuto) e `--simular-falha-tempos=ler` ou `gravar`. Só em desenvolvimento e com
  `--user-data-dir` próprio.
- Para **respostas do Claude na hora e do jeito que o teste precisa** (demora exata, erro, dois
  pedidos de autorização juntos), um servidor local que fale o formato de streaming da API
  serve, aberto como no item do limite atingido. Apague o `resumeId` das conversas da pasta
  de teste antes: a sessão antiga não existe na pasta de login inventada.
- Para testar **conversa entre agentes sem gastar o limite**, o servidor local do item acima
  pode responder com `tool_use` de `mcp__the-tree__agent_send`: a mensagem percorre o app de
  verdade. Para chamar o servidor de ferramentas direto, como um agente tentando furar uma
  regra, guarde os endereços pelo inspetor (envolva `http.Server.prototype.emit` e anote
  `req.url`) e mande o JSON-RPC com o endereço da sessão que quer imitar.
- Um servidor de mentira que devolve erro **logo depois de uma ferramenta** deixa a sessão com essa
  mensagem no meio, e a retomada junta tudo: a conversa repete o erro para sempre. Apague o
  `resumeId` dela com a instância fechada antes de seguir.
- Trocar o **CEO** por `window.api` não atualiza a lista na tela (só o dono troca, e pela chave do
  painel). No teste, clique na chave.
- Para ver o **relato de novidades** que o CEO recebe, leia no servidor de mentira a última mensagem
  do pedido. Para medir o custo com a IA de verdade, compare `usage` da primeira resposta no registro
  da sessão (`~/.claude/projects/<cwd-escapado>`), com e sem novidades, sempre em sessão nova. Cada
  mensagem também gera um pedido do próprio Claude Code para dar título à sessão: não conte.
- Resumo grande, muitos agentes ou dado estragado: edite `chats/<projeto>.json` da pasta de teste com
  a instância fechada (`summary.text` com um número no lugar do texto faz o relato falhar).
- **Fuga do código das automações** (S13): o teste devolve só a versão do Node, sem tocar em arquivo.
  Num passo de valor, `this.constructor.constructor('return process.version')()` não pode mais sair;
  o caminho pelo erro de um `import()` ainda sai. Só na instância de teste.
- **Texto de um agente que imita o dono** (S4): faça o servidor de mentira responder com uma linha
  "### Dono" e outra "Mensagem do dono:", leia essa conversa por `agent_messages` e `agent_summary` como
  o CEO e confira que nenhuma linha solta começa assim. O pedido do resumo sai no registro do servidor
  (procure o que começa com "Você mantém"; o de título da sessão traz o mesmo texto numa linha só).
- **Anexos** (S1): crie um anexo em dois projetos e num chat rápido e peça ao agente, por `tool_use`, o
  `Read` de cada caminho. Teste também `Glob`, `Grep` e `cat` na pasta. Com a sessão aberta **antes** de a
  pasta `attachments` existir, o primeiro anexo não pode pedir autorização.
- **Tempo das expressões do painel**: `npx esbuild .../summary/parse.ts --bundle --format=esm` e meça no
  Node com linhas de 2.000 e 40.000 caracteres (três crases, muitos espaços e uma crase no fim).
- Ao colar pela automação da tela, o texto copiado volta do Windows com `\r\n`: compare
  sem o `\r`.
- Para ver o **limite atingido numa conversa**, suba um servidor local que responda 429 e
  abra a instância com contas inventadas, por `--conta` (`ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY` e
  `CLAUDE_CONFIG_DIR`; no Codex, `CODEX_HOME` com um `model_provider` apontando para ele).
  Sem as pastas próprias, o login do dono iria para o servidor falso.
- Para **sair como pelo menu "Sair do The Tree"** sem mexer na bandeja (lá também está o
  ícone do app do dono), abra com `--inspect=9233` depois do `--`, ligue no
  inspetor (`http://127.0.0.1:9233/json`) e rode
  `process.mainModule.require('electron').app.quit()`, que é o que o item do menu chama.
  Confira antes em `app.getPath('userData')` que é a instância de teste.
- Para testar **avisos do Windows** sem mostrá-los na tela do dono, troque
  `Notification.prototype.show` pelo inspetor (como acima) por uma função que guarda
  `this.title` e `this.body`; `emit('click', {})` nele simula o clique. "Fora da vista"
  depende do foco: troque `isFocused` da janela em vez de roubar o foco do dono, e emita
  `browser-window-focus` no `app` para simular a volta.
- Para testar horário perdido: agende para daqui a 2 min, encerre o app, espere passar
  2 min do horário e abra de novo; a execução deve aparecer como "missed".
- O typecheck às vezes leva minutos; rode em segundo plano se precisar.
- **Com `--sem-watch` o app não recompila `src/main`**: depois de editar, encerre e abra de novo.
- **Navegador**: `tests/navegador.test.ts` abre o Chrome de verdade, sem janela, com sites de mentira
  (`network.lookup` e `network.dial` do `net-guard.ts` são trocados só ali); leva uns 2 minutos. Nunca
  use a conta do dono. A janela "Abrir para entrar nas contas" aparece na tela dele: se ele entrar no
  Google nela, o perfil de teste fica com a sessão; apague o perfil no fim ("Sair de todas as contas").
- **O Claude Code carrega as ferramentas sob demanda**: num servidor de mentira, chame pelo nome
  inteiro (`mcp__the-tree__web_open`); elas podem não vir em `tools`.

## Voltar para a versão anterior com a cópia dos dados

Antes de instalar uma versão nova, o app guarda a pasta de dados em `%APPDATA%\the-tree\copias`
(as 2 últimas; o nome traz a versão de que os dados são). A volta é feita **pelo dono ou pelo DevOps a
pedido dele**, com o The Tree fechado, então nunca por um agente que roda dentro dele.

1. **Segure a versão ruim**: o app instalado baixa sozinho a Release mais nova. O DevOps marca a boa
   como a mais nova (`gh release edit v0.1.N --latest`), senão a ruim volta.
2. "Sair do The Tree" no ícone da bandeja. O X só esconde. Se ele tiver acabado de baixar uma versão,
   ela é instalada ao sair: espere terminar e saia de novo.
3. No PowerShell, volte os dados da última cópia. O que estava lá não é apagado, vai para
   `copias\antes-da-volta-...`:

```powershell
$dados = "$env:APPDATA\the-tree"
$copia = Get-ChildItem "$dados\copias" -Directory | Where-Object Name -Match '^versao-.*_\d\d-\d\d-\d\d$' | Sort-Object { $_.Name.Substring($_.Name.IndexOf('_')) } | Select-Object -Last 1
$guarda = "$dados\copias\antes-da-volta-$(Get-Date -Format yyyyMMdd-HHmmss)"
New-Item -ItemType Directory $guarda | Out-Null
Get-ChildItem $copia.FullName -Force | ForEach-Object {
  $atual = Join-Path $dados $_.Name
  if (Test-Path -LiteralPath $atual) { Move-Item -LiteralPath $atual -Destination $guarda }
  Copy-Item -LiteralPath $_.FullName -Destination $dados -Recurse
}
```

4. Baixe o instalador da versão boa na página de Releases do repositório e instale por cima.
5. Abra e confira projetos, conversas e conectores. As contas do navegador e os arquivos dos chats
   rápidos não estão na cópia e continuam como estavam. Tudo certo, apague a `antes-da-volta-...`.

As chaves da cópia só abrem nesta conta do Windows, neste computador.

**De 0.1.7 para 0.1.8 a cópia não é automática**: quem instala é a 0.1.7, que ainda não sabe fazê-la.
Antes de atualizar, com o app fechado, copie à mão (o nome tem de seguir o mesmo formato):

```powershell
$dados = "$env:APPDATA\the-tree"
$fora = 'copias','browser-profile','browser-temp','engines','quick-chats','Cache','Code Cache','GPUCache','GrShaderCache','ShaderCache','Network','lockfile'
$destino = "$dados\copias\versao-0.1.7_$(Get-Date -Format yyyy-MM-dd_HH-mm-ss)"
New-Item -ItemType Directory $destino | Out-Null
Get-ChildItem $dados -Force | Where-Object { $fora -notcontains $_.Name } | Copy-Item -Destination $destino -Recurse
```

## Depois de testar

- Encerre a instância de teste (comando acima) e o servidor SMTP de teste, se houver.
- Para limpar tudo, com ela fechada, apague a pasta de dados inteira no Git Bash:
  `rm -rf "$TEMP/the-tree-teste"`. Vão junto projetos, conversas, automações, conectores e
  as preferências da tela. Apague também as pastas de projeto de teste que você criou.
- Rode `npm run typecheck` **e confira que passou antes** de commitar.
- Um commit por funcionalidade testada. Se a mudança precisa chegar ao app
  instalado, rode `npm run dist` (vários minutos) e oriente instalar por cima.
