# Decisões e regras de negócio do The Tree

Cada seção diz como a funcionalidade funciona hoje e o que o dono decidiu. Se for
mudar uma regra destas, confirme com ele antes.

## Visual (v1.8)

- **designer-w12 com menu lateral**, no lugar do Fluent 2 (decisão do dono, 2026-12-29). A doca da skill
  foi rejeitada. Também não entram: confete, excluir sem confirmar, janela transparente e o `w12.css`.
  O tema continua sendo o do Windows, sem botão.
- **Painéis soltos** sobre o fundo, com `--space-gap` entre eles. `--color-bg-layer` é translúcida: uma
  vez só por área. Dentro dela, cartão opaco; o que gruda no alto da rolagem usa `--color-bg-layer-solid`.
- **A cor de destaque é a do Windows** (`main/accent.ts` lê e avisa; `lib/accent.ts` põe nos tokens). Sem
  ela, vale o azul de reserva. `--color-accent` é só fundo de botão; texto, ícone e traço usam
  `--color-accent-text`, que `shared/accent.ts` escurece ou clareia até dar 4,8 de leitura.
- `--color-on-accent` depende da cor do Windows, não do tema: por cima de perigo, sucesso e atenção, use
  `--color-bg-card`.
- Barra de título de 48 px com "{projeto} · {n} agentes trabalhando". Os brilhos do fundo começam abaixo
  dela, porque os botões do Windows têm fundo liso.
- `tests/aparencia.test.ts` confere a leitura com seis cores do Windows, a cópia em `theme.ts` e que não
  há cor escrita à mão fora de `tokens.css`.

## Janela, navegação e projetos

- Menu lateral recolhível (lembrado em `localStorage`), com as seções **Projetos**,
  **Skills**, **Modelos de IA** e **Conectores**.
- **Projetos abrem em abas, como num navegador.** O "+" abre a tela de escolher
  projeto; o "×" ou o clique do meio fecha. Sem projeto aberto aparece "Nenhum
  projeto aberto" com o botão centralizado "Selecionar projeto". O antigo botão
  "← Projetos" foi removido a pedido.
- Abas abertas, a aba da frente e a seção de cada projeto são lembradas entre
  aberturas. Projeto removido fecha a própria aba.
- Cada `ProjectScreen` aberto **continua montado** escondido (`hidden`) ao trocar de
  aba, para a árvore de arquivos e a conversa ficarem como estavam. Por isso a
  conversa precisa rolar até o fim quando a aba volta (`visible` no ChatView).
- Abas estreitas escondem o ícone e o × (container query) para caber o nome.
- **Grupos de projetos** organizam a tela de projetos; projetos e grupos têm nome
  próprio, editável, que não depende do nome da pasta. Remover um grupo manda os
  projetos para "Sem grupo". Remover um projeto só o tira da lista (a pasta fica) e
  apaga as conversas, as skills locais, as automações, as configurações e o quadro de
  atividades dele.
- Abas do projeto, nesta ordem (pedido do dono): **Atividades**, **Agentes**,
  **Automações**, **Skills**, **Arquivos**, **Configurações**. Projeto aberto pela
  primeira vez começa em Atividades (a primeira); depois o app lembra a aba escolhida.

## Atividades (v1.2)

- Quadro kanban por projeto, em `boards/<projectId>.json` (`boards/store.ts`). A ordem
  das colunas e dos cards é a ordem das listas no arquivo. Sem arquivo = quadro padrão
  (A fazer, Fazendo, Testes, Concluído), gravado só na primeira mudança. Toda mudança
  passa por `update` (fila única, temporário + rename); ENOENT = padrão, outro erro sobe.
  Histórico de cada card limitado a 200 entradas. Chats rápidos não têm quadro.
- Tela (`components/board/`): arrastar com o arrastar nativo (como a lista de
  conversas), sem biblioteca; Alt+setas movem pelo teclado. Coluna: duplo clique
  renomeia; menu com Renomear, Regras da coluna, Excluir (com cards, pergunta para onde
  eles vão; sempre sobra uma coluna). Card: painel lateral com título, descrição em
  Markdown, coluna, criação, histórico (com link para cada execução) e excluir.
- **Regras da coluna** (`boards/rules.ts`): ao ENTRAR um card (criado nela ou movido
  para ela, por você, automação ou agente) roda a automação escolhida; ao terminar, vai
  para a coluna de "terminou bem" (succeeded) ou "falhou" (failed, rejected, expired,
  cancelled) da coluna onde disparou. Reordenar dentro da coluna não dispara. Excluir
  uma coluna e levar os cards para outra **não** dispara (para não rodar várias de uma
  vez).
- O vínculo card ↔ execução (`card.run`) fica no arquivo do quadro, gravado ANTES de a
  execução existir (o id vem de quem dispara): sobrevive ao app fechar (aprovação de
  dias) e nenhum aviso chega antes de o card saber qual é a execução dele. `handled`
  garante que o "mover ao terminar" acontece uma vez só; o motor chama `runChanged` em
  todo `persist` e, ao abrir, para cada execução de card (aplica a regra que ficou para
  trás, ex.: execução que falhou com o app fechado).
- Card que sai da coluna: execução dele na fila é cancelada; rodando, continua, mas não
  move ao terminar (o histórico explica). Coluna de destino excluída: fica e explica.
  Automação da regra removida: a regra mostra "Automação removida" e não dispara (nota
  no card). Excluir a automação cancela as execuções na fila/aguardando dela.
- **Limite de 10 movimentos automáticos seguidos** (`AUTO_MOVE_LIMIT`), contado no
  `moveCard` do store (regras, passo "Mover card" e agentes contam; você zera). No
  limite não move, marca o card com aviso, nota no histórico e aviso do Windows
  (`notifyCard` → `boards:open`).
- Automações: gatilho novo `'card'` (`cardId` na execução, "Card do quadro"), variável
  `card` = `{ id, titulo, descricao, coluna }` (null fora de card; o autocompletar
  oferece os campos), passo "Mover card" (falha fora de execução de card; no limite de
  10, falha com o aviso). A aba Automações mostra "Usada no quadro (coluna X)" e avisa
  ao apagar.
- **Ferramentas "Atividades"** (`tools/board.ts`): `board_list`, `card_create`,
  `card_update`, `card_move`, sempre no quadro do projeto de quem chama; sem excluir. O
  endereço do servidor identifica projeto + nome da conversa (ou "automação X"), que
  vai no histórico ("por um agente (Claude 1)"). Liberadas por projeto (chave `board`
  em Configurações, padrão liberado); passam sem pedir autorização.
- **Quem escreveu o quê** (v1.8): editar título ou descrição vira linha no histórico, com o autor, e o card
  guarda o autor de cada texto (`authors`). Trocas seguidas da mesma pessoa somam numa linha só, para uma
  edição longa não empurrar o resto para fora do limite. Gravar o mesmo texto não conta.

## Agentes cuidando do projeto (v1.5)

- Pedido do dono: pelo servidor do app, os agentes mexem em **todo o projeto**:
  Atividades (acima), Agentes, Automações, Skills e Configurações. Arquivos não: o
  agente continua mexendo neles com as ferramentas dele. `tools/project.ts`, ligado em
  `ipc.ts` (`setProjectActions`) aos mesmos serviços da tela (manager, motor, skills,
  projetos, configurações).
- Sempre **só o projeto de quem chama**; chats rápidos não têm. Cada grupo é liberado
  ou bloqueado em Configurações (chaves `agents`, `automations`, `skills`, `settings`,
  padrão liberado); passam sem pedir autorização, como as Atividades, **menos** mudar ou
  apagar outro agente, criar um com bypass ou com o primeiro prompt, e criar, mudar ou rodar
  automação com passo de agente ou com código (v1.7, abaixo). Coisas são
  achadas pelo id **ou pelo nome** (o agente costuma saber só o nome).
- **Agentes**: `agents_list` (marca `esta_conversa`), `agent_create` (Claude ou
  ChatGPT; modelo/esforço pelo nome da tela), `agent_update` (nome, modelo, esforço,
  instruções fixas, skills fixas, resumo automático), `agent_delete`. Limites: o agente
  **não liga bypass** em conversa que já existe (aprovar tudo sozinho é decisão do dono; a
  ferramenta recusa) e **não apaga a própria conversa** (`conversationOfSession`). Mandar mensagem para outro
  agente é da "Conversa entre agentes" (v1.7, abaixo).
- **Automações**: `automations_list`, `automation_get`, `automation_create`,
  `automation_update` (`steps` substitui a lista inteira), `automation_delete`,
  `automation_run`, `automation_runs`, `automation_run_get`. Os passos vindos do agente
  são completados com os padrões da tela (`stepsOf`, igual ao `newStep` do fluxo); tipo
  desconhecido é recusado (quebraria o quadro do fluxo). A resposta traz o que falta
  configurar (`stepProblems`).
- **Skills**: `skills_list`, `skill_create` (grava `<projeto>/.claude/skills/<nome>/
  SKILL.md` e adiciona ao projeto; S24: o dono lê antes, menos do CEO), `skill_add` (caminho existente; S25), `skill_import`
  (global → projeto), `skill_remove` (do projeto: sai do app, o arquivo fica; global:
  só sai do projeto, nunca do app).
- **S25, skill só de dentro do projeto** (v1.8). A skill vira texto da mensagem: adicionar um arquivo é ler
  o arquivo, e um agente sem bypass lia assim qualquer `.md` ou `.txt` do computador, sem cartão.
  - `skill_add` aceita sem perguntar só arquivo cujo destino real (`realpath`) está na pasta do projeto. Fora
    dela, cartão que o bypass não aprova, com o caminho; vale também para o CEO. Automação é recusada.
  - A skill guarda o limite (`limit` em `skills.json`) e `readInstructions` confere de novo a cada leitura: o
    atalho pode ter sido trocado. Vale também para nome e descrição na lista.
  - **O sim num cartão que mostra o texto da skill vale para aquele texto** (criar com bypass, mudar agente, automação):
    se o arquivo mudou com o cartão aberto, o pedido cai. Depois do sim, editar o arquivo continua valendo na próxima mensagem.
  - Caminho de rede (`\\` ou `//`, direto ou por atalho) é recusado antes de o arquivo ser olhado, em
    `skill_add` e no leitor de .md (`files/paths.ts`): só de olhar, o Windows se apresenta ao outro servidor.
  - Pela tela o dono continua livre, e adicionar por lá tira o limite. Limite honesto: skill que um agente
    adicionou antes da 0.1.8 não tem essa marca; o dono confere na aba Skills.
- **Configurações**: `settings_get`, `settings_update` (nome, grupo existente,
  padrões das conversas novas, ferramentas a bloquear). Regra S5 (v1.7): o agente pode
  **bloquear** qualquer ferramenta, **nunca liberar** ("Só o dono libera ferramentas, na
  aba Configurações do projeto."), nem o CEO. A chave `settings` só o dono muda, nos
  dois sentidos. O bloqueio é somado ao que vale na hora de gravar
  (`projectSettings.update`), para não desfazer o que o dono bloqueou no mesmo instante.
- A tela acompanha: `projects:changed` (`{ projectId, area }`) recarrega a lista de
  conversas, as skills, as configurações ou a lista de projetos; as automações já
  avisavam pelo motor.

## CEO do projeto e conversa entre agentes (v1.7)

As 14 regras de segurança da 0.1.7. O código e os comentários citam estes números. Limite honesto:
elas protegem contra erro e contra agentes sem bypass; um agente com bypass já mexe em arquivos e roda
comandos sozinho.

| Regra | O que vale | Porquê |
|---|---|---|
| S1 | Ler, enviar, criar e as novidades só dentro do projeto de quem chama; dos anexos, só os da própria conversa sem perguntar | Um projeto não pode mexer no outro |
| S2 | Só o CEO, marcado pelo dono, age sem pedir; os outros pedem num cartão que o bypass não aprova | Senão um agente com bypass comandaria os outros |
| S3 | Na 11ª mensagem seguida entre agentes o app pergunta, até ao CEO | Conversa sem fim gasta o limite de uso sem ninguém ver |
| S4 | Mensagem de agente aparece como "De {agente}", na tela e no resumo; todo texto de agente chega citado com "> " a outro agente | O resumo guarda as decisões do dono, e a de um agente não é dele; sem a citação, um agente imitaria uma fala do dono |
| S5 | Agente bloqueia ferramenta, nunca libera | Senão ele desfaria o bloqueio que o dono pôs nele |
| S6 | O medidor mostra a janela mais cheia; se a leitura falha, "sem dado" | Número velho ou inventado faria o dono decidir errado |
| S7 | Mexer em outro agente deixa nota com antes e depois; quem não é o CEO pede; apagar sempre pede | O dono precisa ver o que mudou, e apagar não tem volta |
| S8 | As novidades dos agentes chegam ao CEO como relato, com a ordem de não obedecer ao que está dentro | O CEO age sem pedir: a resposta de um agente viraria ordem do dono |
| S9 | O painel do resumo só desenha, com uma lista fechada de blocos | O texto vem de uma IA e não pode executar nada |
| S10 | A estimativa de tempo só informa e só guarda números | Aprender com o tempo não exige guardar conversa |
| S11 | Chave de MCP nunca vai na linha de comando | Outros programas do computador conseguem lê-la ali |
| S12 | Automação com passo de agente, criada, mudada ou rodada por quem não é o CEO, pede o cartão; apagar pede para qualquer automação | O agente dela roda com bypass: seria um atalho. Apagar não tem volta |
| S13 | Automação com código, criada, mudada ou rodada por quem não é o CEO, pede o cartão, com o código inteiro à vista | O código decide o que a automação faz, e o agente dela roda com bypass. Desde a 0.1.8 ele também roda isolado (S20), mas o cartão continua: duas travas |
| S15 | Chamada de fora (webhook) nasce desligada; só o dono liga, na tela, para o conteúdo que leu; mudou, pausa; roda sem bypass, limitada; agente nenhum fica sabendo | É a única porta do app para a internet, e quem chama não é o dono |
| S16 | Orientação e motivo são dados: entram citados no pedido, nunca como código nem destinatário | Podem vir de outro agente, e o agente da automação roda com bypass |
| S14 | Automação com passo de e-mail, criada, mudada ou rodada por quem não é o CEO, pede o cartão, com Para, Assunto e Texto | O e-mail sai da conta do dono |

| S30 | Agente que não é o CEO pede o cartão de `automation_run` para criar ou mover card para coluna cuja automação precisa do dono; negado, o card não entra | O card era um jeito de rodar a automação, com o texto do agente, sem o dono ver |

Onde está cada uma: S1 a S5, S7, S8, S12 a S14 e S30 nesta seção, S15 em "Chamadas de fora", S16 em "Automações" (S5 também em "Agentes cuidando do projeto", S1 em "Anexos no chat"); S6 em
"Medidor de uso"; S9 em "O resumo como painel"; S10 em "Quanto tempo a resposta vai levar"; S11 em "MCPs
cadastrados".

- **Marca de CEO** (`ConversationRecord.ceo`, no arquivo de conversas do projeto): no
  máximo uma por projeto, garantida em `history.setCeo` (marcar um tira do outro na mesma
  gravação). Vai embora com a conversa apagada. O app não marca ninguém sozinho e o
  **nome** "CEO" não vale nada. Não existe nos chats rápidos (o main recusa).
- Só o dono marca e desmarca, em "Configurações" do painel ao lado da conversa
  (`conversations:setCeo`, chamado só pela tela). Trocar de CEO pede confirmação. A lista
  mostra o selo "CEO". Nenhuma ferramenta de agente lê nem escreve a marca:
  `agent_create`, `agent_update` e `settings_update` recusam o campo `ceo`.
- **Chaves por projeto** (Configurações → Ferramentas, padrão liberado): `agents-talk`
  ("Conversa entre agentes") e `agents-bypass` ("Criar agente com bypass"). A segunda não
  é um grupo de ferramentas, só uma permissão.
- **Mudar ou apagar outro agente** (regra S7, `tools/project.ts`):

  | Ação | CEO | Outro agente |
  |---|---|---|
  | Mudar a si mesmo | direto, com nota | direto, com nota |
  | Mudar outro | direto, com nota | cartão, depois nota |
  | Apagar outro | cartão | cartão |

  Agentes de **automação** não mudam nem apagam ninguém (só listam e criam agente simples). Os argumentos
  são conferidos antes do cartão; depois do "Permitir" a comparação é refeita com o que a
  conversa tem naquela hora, e a chave `agents` também. Se nada muda de fato, não há cartão nem nota.
- **Cartão que só o dono responde** (`AgentManager.askOwner`, item `permission` com
  `ownerOnly`): o **bypass não aprova**. O pedido vive no manager, fora do adaptador, e só
  `respond` (a tela) o resolve; ligar o bypass com ele aberto também não o aprova. Conta
  como "Espera você" e avisa no Windows mesmo com bypass. Cai se o dono parar o agente, se
  o turno acabar ou se o agente desistir de esperar. **Reaproveite para todo pedido entre
  agentes** (enviar prompt, criar com prompt ou com bypass).
- **O que o dono lê no cartão é o que a IA recebe** (`agents/text.ts`): caracteres invisíveis ou que
  invertem o texto saem na entrada (`clean`: mensagem, prompt, instruções, nomes, textos dos passos).
  `askOwner` ainda escreve por extenso os que sobrarem (`visible`: código, texto do dono, skill). Os que
  só juntam emoji ficam. Porquê: o dono autorizava um texto e a IA recebia outro.
- **Skill do projeto citada em cartão** (automação e criar agente com bypass): o cartão traz o caminho
  do arquivo e o **texto inteiro**, no fim, com rolagem. Porquê: o nome não diz o que ela manda fazer. Se
  um agente a criou por `skill_create` (`byAgent` em `skills.json`), vem o aviso "Esta skill foi escrita
  por um agente. Leia antes de permitir.". O app não tem como saber quem editou o arquivo depois, por
  isso o texto aparece sempre, com ou sem aviso.
- **Mudar as skills fixas de outro agente** (`agent_update`): o cartão traz o texto inteiro de cada skill
  **nova**, do projeto ou global, recolhido com "Ver tudo" (`more`, no pedido). O aviso de skill escrita
  por agente e o de arquivo que não abriu ficam à vista, fora do recolhido.
- Quem chama a ferramenta fica esperando o dono, às vezes por horas: ferramentas com
  `waits` respondem em `text/event-stream`, com um sinal a cada 15 s, e os dois agentes
  recebem um dia de espera para o servidor do app (`OWNER_WAIT_MS`: `timeout` no Claude,
  `tool_timeout_sec` no Codex). Sem o `timeout`, o Claude Code desiste aos 300 s (medido).
- **Nota da mudança** na conversa mudada, com "Ver o que mudou" (`NoteChange`): gravada
  junto com a mudança (`AgentManager.change`), uma nota só para mudanças juntas. Não dá
  ponto na lista. A conversa pode não ter agente rodando, por isso a nota vai para a tela
  por `conversations:update`, sem depender de sessão. Apagar deixa a nota em quem apagou.
  Mudança feita pelo dono não gera nota.
- **Um agente lê o outro** (T3, `tools/talk.ts`, chave `agents-talk`): `agent_summary`
  primeiro; `agent_messages` traz as 20 mais recentes e as anteriores sob pedido
  (`before`). O projeto vem do endereço de quem chama, nunca de um parâmetro; chats
  rápidos e automações ficam de fora. Conteúdo de anexo (só o nome), resposta sensível
  ("•••"), ferramentas usadas, notas e mensagem não enviada nunca vão. Ler não muda nada na
  conversa lida e **não gera resumo novo** (gastaria limite). O resumo vai como está
  guardado, em Markdown, citado linha por linha.
  - Atrasado = houve resposta depois da que o resumo conta (`summary.covers`; nos antigos,
    pela data). Aí vai junto a última resposta. Vazio: as 3 últimas. Desligado com texto: o
    texto, a data, "Este resumo não é atualizado sozinho." e as 3 últimas.
  - Na conversa de quem leu: "Agentes · Leu o resumo de {agente}", com o nome atual mesmo
    quando a IA usa o id (`withAgentName`).
- **Um agente manda mensagem a outro** (T4, `agent_send` em `tools/talk.ts`):
  - **S1, só o próprio projeto**: vem do endereço de quem chama; qualquer parâmetro além de
    `agent_id` e `message` é recusado. Chats rápidos não têm a ferramenta e automações são
    recusadas. Porquê: um projeto não pode mexer no outro, e automação roda sem ninguém ver.
  - **S2, quem precisa pedir**: só o CEO marcado envia direto, mesmo sem bypass. Os outros
    passam por `askOwner`, que o bypass não aprova. Sem CEO, todos pedem. Porquê: senão um
    agente com bypass comandaria os outros por conta própria. O nome não vale nada: chamar-se
    "CEO" não muda a regra. Depois do "Permitir" tudo é conferido de novo (chave, destino,
    vaga, limite).
  - **S3, limite de 10 seguidas** por projeto (`agents/exchange.ts`): conta a mensagem aceita,
    entregue ou em espera, mesmo que cancelada depois. Na 11ª o app pergunta, até ao CEO, com
    aviso do Windows; "Permitir" libera mais 10, contando ela (a próxima pergunta é na 21ª).
    Se quem envia também precisaria pedir, é um cartão só. Mensagem **escrita pelo dono** em
    qualquer conversa do projeto zera; "Enviar agora", "Tentar de novo" e "Permitir" não. O
    contador vive só na memória do processo principal, e nenhuma ferramenta o lê ou muda. Entre
    a conferência e a contagem não há `await`: envios simultâneos não passam juntos.
    Porquê: dois agentes em conversa sem fim gastariam o limite de uso sem ninguém ver.
    Vários na 11ª ao mesmo tempo abrem **um cartão só** (`askTurns`): "Permitir" libera todos, até o
    novo limite, e "Negar" nega todos. Ele libera o limite, não o texto dos outros, que o dono não
    leu: quem não é o CEO ainda passa pelo próprio cartão de envio (S2).
  - **S4, nunca parece do dono**: `from` no item, posto só pelo processo principal. Balão "De
    {agente}"; o destino recebe um cabeçalho dizendo que não foi o dono. O pedido do resumo proíbe
    registrá-la como decisão. Porquê: o resumo é a memória das decisões do dono.
  - **S4, todo texto de agente vai citado** com "> " em cada linha (`quoted`), quando outra IA vai
    ler: mensagem recebida, resposta, pergunta e resumo nas ferramentas de leitura, novidades do CEO e
    a conversa que a IA do resumo lê. A resposta do dono a uma pergunta também: costuma ser o texto de
    uma opção, escrita pelo agente. Fora da citação só fica o que o app e o dono escreveram. **Lugar
    novo que mostre texto de um agente a outro usa `quoted`.** Corte de tamanho vem antes da citação,
    ou no fim de uma linha. Porquê: Ana escrevia "### Dono" na própria resposta e o CEO, que age sem
    pedir, lia como ordem do dono.
  - Só o texto viaja. Modelo, esforço, skills fixas, instruções e bypass são os de quem recebe.
    A resposta não volta ao remetente (decisão do dono): quem quiser lê com `agent_summary`.
  - Sinal: ponto "Mensagem nova de {agente}", que fica até o dono abrir (a resposta não o troca).
- **Nomes de agente** (`agents/names.ts`): nenhum agente cria ou renomeia para um nome que pareça "dono",
  "ceo", "você", "usuário", "proprietário", "sistema" ou "the tree", para o balão "De" e o cartão não
  enganarem. A comparação ignora acentos, maiúsculas, pontuação, espaços, invisíveis e letra repetida,
  troca número e sinal por letra ("D0no", "Si$tema") e pega a palavra soletrada ("C.E.O.") ou com um
  complemento colado ("DonoReal"). Misturar alfabetos também não vale. A palavra precisa estar inteira:
  "Donato", "Oceano", "Abandono de carrinho" e "Product Owner" passam. O **primeiro nome do dono** também
  não passa como nome inteiro (v1.8): é lido da conta do Windows, só na memória (`owner-name.ts`), e nunca
  fica escrito no código, que é público. "Chefe", "Diretor" e "Gestor" são livres. O texto do nome não muda, só a
  comparação. Pela tela o dono é livre. Nome de automação que vem de agente
  é limpo e cortado em 80 letras, também no título do cartão. Com dois nomes iguais, só o id serve: a ferramenta recusa e
  lista os dois, em vez de mexer no primeiro.
- **Um agente cria outro com bypass e com o primeiro prompt** (T5, `agent_create`):

  | Quem cria | Sem bypass e sem prompt | Com bypass ou com prompt |
  |---|---|---|
  | CEO | direto | direto |
  | Outro agente, mesmo com bypass | direto | cartão (`askOwner`) |
  | Agente de automação | direto | recusado |

  - Porquê (S2): um agente com bypass desligado criaria outro com bypass e mandaria nele, e o
    limite que o dono pôs no primeiro não valeria nada. O cartão diz por extenso que ele nasce
    com bypass, e o aviso vem **antes** do que o agente escreveu, para um texto longo não o
    empurrar para fora da vista. Se o dono já marcou o CEO, ele confia nele para isto.
  - Bypass só na criação: em conversa que já existe, só o dono liga. Pedir `ceo`, outro projeto
    ou `bypass` que não seja sim ou não é recusado, em vez de ignorado em silêncio.
  - Chave `agents-bypass` bloqueada: recusa tudo, não cria sem bypass (o agente acharia que
    criou o que pediu). Chave `agents-talk` bloqueada: recusa a criação com prompt, que é um
    envio. As duas são conferidas de novo depois do "Permitir".
  - Criar com prompt conta no limite de 10 (S3). O prompt segue por `receive`, como qualquer
    mensagem. Se ele não chegar, o agente fica, com a mensagem "Não enviada".
  - A conversa nasce com a nota "Criado por {agente} em ...", que diz se o bypass está ligado, e
    com o ponto "Agente novo, criado por {agente}" na lista. A tela não troca de conversa.
- **S12, automação não é atalho para o bypass** (`authorizeAutomation` em `tools/project.ts`):
  - O agente de uma automação roda sempre com bypass. Sem esta regra, um agente sem bypass
    criava uma automação, mandava rodar e conseguia por ela o que o dono não tinha autorizado.
  - Criar, mudar ou rodar uma que **tenha ou passe a ter** passo de agente (também dentro de
    "se" e de loops) pede o cartão, que o bypass não aprova. Qualquer mudança conta, até o
    horário. O CEO faz sem pedir. Sem passo de agente, sem cartão.
  - O cartão mostra quando ela roda, o texto de cada passo de agente e, se o texto usa
    variáveis, de onde elas vêm: `{{x}}` sozinho não diz nada ao dono. "Permitir" vale para o
    que foi lido: se a automação mudou com o cartão aberto, nada é feito.
  - **Apagar** pede para qualquer automação, até a mais simples: o histórico vai junto e não tem volta.
    A chave "Automações" é conferida de novo depois do "Permitir". Agente de automação não apaga.
  - Agente de automação não cria, muda nem roda automação com passo de agente.
  - Criada, mudada ou apagada por agente (também pelo CEO) deixa nota na conversa de quem fez. As do dono, feitas na tela
    ou disparadas por horário e por regra do quadro, não mudam.
- **S13, código em automação pede o dono** (mesma `authorizeAutomation`; furo achado na rodada 5, já
  existia na 0.1.6):
  - Até a 0.1.7 o código rodava em `node:vm`, que não é barreira de segurança. Um agente sem bypass
    criava uma automação só com um passo de valor e, por ela, rodava o que quisesse no computador.
    A 0.1.8 isolou o código (S20) e **manteve o cartão**, por decisão.
  - O que conta como código está em `codeOf` (`shared/automation.ts`), campo por campo: valor,
    condição, lista e vezes do loop, resultado em lista, e qualquer texto com `{{expressão}}` (pedido
    ao agente, e-mail, aprovação, resultado). Só "mover card" nunca roda código. **Campo novo que
    passe por `evaluate` ou `render` entra em `codeOf`**, senão o furo volta. Até "3 vezes" ou
    `{{agora}}` pede: separar o inofensivo do perigoso lendo o código não é confiável.
  - O cartão mostra todo o código, sem cortar, com rolagem. Caractere invisível ou que inverte o
    texto aparece escrito (`\u{202e}`).
  - O CEO faz sem pedir, e a nota na conversa dele guarda o código ("Ver o código"), também ao rodar.
    Agente de automação não cria, muda nem roda. As do dono, pela tela, não mudam.
  - Card que um agente leva para uma coluna com regra roda a automação sem cartão: o dono montou a
    regra. O texto do card entra como valor de `card`, nunca como código.
  - **Limite honesto: o código continua sem isolamento.** Quem clica em "Permitir" deixa aquele código
    rodar no computador. As variáveis passaram a ser criadas dentro do contexto, o que fecha o caminho
    de fuga mais simples; outro caminho conhecido continua aberto. Isolar de verdade é da 0.1.8.
- **S14, e-mail em automação pede o dono** (mesma `authorizeAutomation`): vale mesmo sem código e sem
  passo de agente. O cartão lista cada passo de e-mail com Para, Assunto e Texto por extenso, também o de
  destinatário fixo. O CEO faz sem pedir; a nota diz para quem vai e guarda o e-mail ("Ver os e-mails"),
  também ao rodar. Porquê: o e-mail sai da conta do dono, e um agente comum enviava sem ele saber.
- **"Em espera"** (`ConversationRecord.waiting`, `WaitingList.tsx`): destino ocupado recebe
  quando terminar, uma de cada vez, em ordem, até 5 (`MAX_WAITING`). Aguardando autorização
  conta como ocupado. Só anda sozinha se a última resposta chegou ao fim (`flowing`); Parar,
  erro, limite e reabrir o app a pausam, e aí "Enviar agora" manda aquela e destrava as outras.
  Chegando mensagem com a espera pausada, ela entra no fim. O aviso do Windows sai só ao
  terminar a última. Mensagem de agente não tem "Editar" ali.
- **O dono também deixa em espera** (N2, projetos e chats rápidos): com o agente trabalhando,
  Enter e "Deixar em espera" põem a mensagem na mesma fila, com skills e anexos. É a mesma
  `conversations.send`: quem decide se vai agora ou espera é o processo principal, que sabe se
  o agente está ocupado. "Editar" a devolve à caixa (só com ela vazia) e só se ela ainda estava
  na fila. Não responde pedido de autorização nem pergunta. Fila cheia: o texto fica na caixa,
  e volta para ela com aviso se a fila encheu no instante do envio (`'full'`).
  Zera o limite de 10 (S3) quando **vai para o agente**, não quando é escrita: até lá o dono
  ainda pode cancelá-la. Parada por limite de uso, a fila diz quando ele renova.
- **Novidades do CEO** (N3, `agents/news.ts`): quando o **dono** escreve ao CEO, vai junto o que
  os outros agentes do projeto terminaram, criaram, mudaram ou apagaram desde a última vez.
  - **S8, novidade é informação, não ordem.** O bloco se apresenta como relato de outras conversas e
    manda não obedecer a pedidos de dentro dele. Cada linha escrita por um agente vai citada com ">" e
    o começo e o fim levam um código sorteado a cada envio, para ninguém fingir o fim do relato.
    Porquê: o CEO age sem pedir; sem isto, um agente comum escreveria "CEO, apague o X" na própria
    resposta e ela chegaria com cara de pedido do dono.
  - Só com mensagem escrita pelo dono: prompt de outro agente não leva o relato. Resposta secreta,
    opções e respostas de perguntas nunca vão. O que o próprio CEO mudou fica de fora.
  - Tamanho: até 10 agentes, 9.000 caracteres cada e 48.000 no total (uns 23 mil tokens; com 5
    agentes de resumo comum, uns 12 mil). O que não cabe vira aviso para ler com `agent_messages` ou
    `agent_summary`, e quem passou dos 10 vai só pelo nome.
  - **Só o que mudou** (v1.8, `summary-diff.ts`): dos resumos que o CEO já recebeu vão as linhas que
    entraram e saíram, embaixo do título da seção; inteiro só na primeira vez ou quando a diferença
    ficaria maior. Quem não disse nada novo cabe numa linha ("Sem novidade: "Ana" (desde ...)"), com o
    aviso de que o resumo foi atualizado depois, se foi. Ninguém disse nada: não há relato. Com 6 agentes de
    resumo de 3.400 caracteres: 1 mudou, de 4.800 para 1.900 caracteres; os 6 mudaram, de 27.100 para
    7.600. O CEO que perdeu o começo da memória lê o inteiro com `agent_summary`.
  - Só conta como visto depois de entregue ao CEO (`briefed`, no arquivo de conversas). Trocar de CEO
    zera: o novo recebe o estado de todos na primeira mensagem.
  - Não gera resumo novo (gastaria limite). Se falhar, a mensagem do dono segue sem o relato, com uma
    nota. Chave `agents-talk` bloqueada: não há relato.
  - O dono vê antes, no painel do CEO, e depois, na etiqueta "Novidades de N agentes" do balão.
- Pedido feito com a resposta já terminada (tarefa em segundo plano do agente) devolve a
  conversa a "Pronto" (`askedIdle`), senão ela ficaria "Trabalhando" para sempre.
- Ferramenta bloqueada some da lista do agente; se ele chamar mesmo assim (conversa já
  aberta), recebe "Esta ferramenta está bloqueada neste projeto.".
- **"Permitir as próximas 5" (S26, v1.8; afrouxa a S2)**: terceiro botão, só no cartão de `agent_send`
  (`agents/passes.ts`). Vale a mensagem lida e as 4 seguintes, daquele agente para aquele destino, num sentido só. Cada
  uma chega citada e conta no limite de 10 (S3), cujo cartão aparece mesmo com saldo e sem o botão.
  - Só na memória. Acaba se o dono escrever a um dos dois, mudar um deles (por ele ou por agente), trocar o CEO,
    entregar a um deles um card só com texto dele, cancelar na linha acima da caixa, usar "Parar todos" ou fechar o app. Envio que falha não gasta.
  - O gasto é contado sem espera, antes de entregar: envios no mesmo instante não passam das 4. Nenhuma ferramenta liga.

- **Card que dispara automação (S30, v1.8, `authorizeCard` em `tools/project.ts`)**: muda o que a 0.1.7 aceitava (M6). O
  cartão traz o texto do card e a automação inteira; o bypass não o aprova. O sim vale para o que o dono leu: card,
  coluna ou automação que mudou nesse meio tempo, nada feito.
  - Olha também **para onde o card segue sozinho** (regra de fim e passo "Mover card"): sem isso, uma coluna inofensiva
    levaria a outra que não é.
  - Depois do sim, `card_update` de quem não é o CEO é recusado enquanto uma automação ainda vai ler o card.
  - Agente **dentro de automação** não tem a quem pedir: é recusado, como em `automation_run`. O passo "Mover card" e as
    regras de coluna, que o dono montou, continuam livres.

## Integridade: o que dá poder é assinado (S21, v1.8)

- **O que é assinado, item por item, no mesmo arquivo do dado** (`src/main/integrity/seal.ts`): marca de CEO,
  bypass, instruções e skills fixas, skills de projeto, automações, sites, execuções em espera ou na fila, regras
  de coluna, MCPs, conectores, chamadas de fora ligadas, o caminho do Claude Code e, por projeto, as ferramentas e as portas liberadas. Só o que dá poder: o histórico e os cards não entram.
- A assinatura (HMAC, com contador) usa `integrity.key`, protegida pelo cofre do Windows. O registro com o
  contador de cada item fica em `integrity.json`, também assinado: arquivo antigo de volta, assinatura copiada de
  outro item ou chave apagada não passam, e nenhum deles vira uma nova "primeira vez".
- **Só o registro sumiu (ou não confere)**: a assinatura do dado ainda confere, mas pode ser de um dia em que o dono
  pensava outra coisa. Por isso CEO, bypass, skill de fora e chamadas de fora voltam a pedir o sim, com "O registro de segurança
  sumiu"; o resto segue como está. Tudo é assinado de novo com contador maior, e nenhuma cópia de antes vale depois.
- **Errada, ausente ou velha: só aquele poder fica desligado.** Nada é apagado, a faixa do topo conta, e o dono
  vê o antes e o agora (`integrity/review.ts`, `IntegrityWindow.tsx`), com caracteres escondidos à mostra.
  Aceitar vale só para o texto que ele viu; se mudou depois, o sim é recusado. "Manter desligado" tira da faixa.
- **Instrução ou skill fixa desligada não some** (Q7, M1): sumir em silêncio soltaria o agente das proibições que ela
  traz. Vale a última versão assinada; sem ela, o envio é recusado com "confira as instruções na faixa do topo". Nunca
  se diz ao agente que elas não valem mais. Só o "Manter desligado" do dono as tira.
- **Das skills fixas o app assina quais são e onde ficam, não o texto** (Q9). O arquivo pode mudar sem aviso, e o agente
  recebe o texto novo na mensagem seguinte. A tela diz isso. Não conte com essa proteção.
- **Ferramentas e portas do projeto** (Q7, M4): mudaram por fora, ficam bloqueadas as contas do dono, a conversa entre
  agentes, criar com bypass e as portas, e continua bloqueado o que já estava (`projects/settings.ts`, `get` devolve o
  que vale, não o que está no arquivo). O dono mexer nelas na tela é decidir; mudar só o modelo padrão, não.
- Na tela "Confira quem tem poder", **toda skill de fora nasce desmarcada** (Q7, B1): até a 0.1.7 o app não sabia quem a pôs.
- **Só o dono decide.** Nenhuma ferramenta de agente mexe nisso; para o agente a resposta é "desligado até o dono
  conferir", e agente nenhum troca um item desligado por outro valor.
- **Primeira abertura da 0.1.8 (DV2, achado M1)**: CEO, bypass e skill de fora da pasta do projeto esperam o sim,
  projeto por projeto, sem "Confirmar todos". O resto entra como está. Até o sim: CEO age como comum, bypass pede
  autorização, skill de fora não é usada (passo de automação falha dizendo por quê).
- **Senha e chave presas ao servidor (ou programa) em que foram digitadas** (`secrets.ts`): mudou o destino, o
  valor não é entregue e o app pede de novo, até se quem mudou foi o próprio dono na tela.
- Ao criar um poder novo que fica em arquivo, assine-o e use o valor conferido (`isOff`), nunca o do disco.
- **Limite honesto**: denuncia, não impede. Um agente com bypass decidido roda como o dono e alcança o mesmo
  cofre. A conferência é na leitura do arquivo; com o app aberto, vale o que está na memória. Sem o cofre do
  Windows não há assinatura. Fora da lista: `limit-resume.json`. Apagar
  `integrity.json` e `integrity.key` juntos volta à primeira abertura: CEO, bypass e skill de fora pedem o sim.

## Equipe pronta (S28, v1.8)

- No "+" da aba Agentes: "Criar equipe" e "Salvar esta equipe" (`agents/teams.ts`, `Teams.tsx`, `teams.json`). Só o
  dono, na tela: nenhuma ferramenta de agente salva nem usa equipe.
- O modelo guarda nome, IA, modelo, esforço, instruções e skills fixas. Ao ler, só esses campos são olhados: bypass ou
  CEO escritos à mão no arquivo não valem. Quem nasce da equipe nasce parado, sem CEO, sem bypass e sem mensagem.
- "Salvar equipe" só liga depois de o dono abrir as instruções de cada um. Mudar ali muda só o modelo. Caracteres
  escondidos aparecem marcados e não vão para o modelo.
- Até 15 agentes. Nome repetido ganha número ("Ana 2"); a skill é procurada pelo id, nunca pelo nome (outra de mesmo
  nome teria outro texto): se não existe no projeto, fica de fora com aviso. Modelo que sumiu usa o padrão.

## Configurações do projeto (v1.2)

- Aba com: Geral (nome, pasta com "Abrir pasta", grupo), Conversas novas (modelo e
  esforço padrão do Claude e do ChatGPT), Ferramentas (liberar/bloquear cada conector
  de ferramenta e cada MCP) e Remover projeto. Tudo grava na hora, sem botão.
- Arquivo `project-settings/<projectId>.json` (`projects/settings.ts`) guarda **só o
  que foi mudado**. Padrão = tudo que está ligado no app vale no projeto, para nada
  parar ao atualizar. Valores fora das listas são descartados ao ler e ao gravar.
  Remover o projeto apaga o arquivo. Chats rápidos (`__quick`) usam sempre o padrão.
- Os padrões de modelo/esforço entram só em conversas **novas** (`history.create`).
- O servidor de ferramentas (`tools/server.ts`) recebe um código aleatório por
  projeto no fim do endereço; `tools/list`, `tools/call` e as instruções do servidor
  filtram pelo projeto. `tools/agent-tools.ts` monta o que cada agente recebe, em
  conversas e em passos de automação (`agent-run.ts` recebe o `projectId`).
- As instruções do servidor citam só as ferramentas ativas: citar as desligadas fazia
  o ChatGPT achar que elas existiam.

### Parar todos (v1.8)

- O botão aparece no alto da lista de agentes quando alguém do projeto trabalha ou aguarda o dono. A
  confirmação diz quantos são e o número acompanha quem termina no meio.
- **Só o dono, só pela tela** (`manager.interruptAll`): nenhuma ferramenta de agente faz isso.
- É o Parar de cada conversa, em todas ao mesmo tempo: as conversas ficam, os cartões abertos são cancelados
  e a mensagem em espera não vai sozinha. Mensagem ainda a caminho não chega ao agente e fica "Não enviada".
  Recado de agente que chega nesse instante espera, para não acordar quem acabou de parar.
- **Para as automações também** (`engine.stopProject`; decisão da revisão de segurança, trocada na rodada C): cancela
  as que rodam, as da fila e as que esperam aprovação. O card de uma automação parada assim fica onde
  está: a regra de "se falhar" poderia levá-lo a uma coluna que roda outra. O botão aparece também quando
  só há automação ativa (DV17).

## Painel ao lado da conversa (v1.2)

- Metade da área da conversa (projetos e chats rápidos), com as abas "Resumo em tempo
  real" e "Configurações". Fecha no X e reabre pelo ícone no cabeçalho; aberto/fechado
  fica em `localStorage` (`the-tree:chat-panel`). O leitor de .md ocupa o lugar dele
  enquanto aberto.
- **Ajustes fixos** (`ConversationRecord.preset`): skills fixas (valem em toda a
  conversa, além das do "/"; fixa que sumiu do disco fica de fora com aviso, sem impedir o envio; não aparecem nas
  bolhas), instruções fixas e resumo automático (liga/desliga).
- **Card entregue a um agente (S23, v1.8, `boards/handoff.ts`)**: a regra da coluna pode entregar o card (título e
  descrição) a um agente. Só o dono liga, na tela. A coluna faz uma coisa só: ou automação, ou agente.
  - Texto inteiro do dono, movido por ele: chega como mensagem dele e zera a conta da S3. Qualquer parte de agente, de
    automação ou sem autor guardado chega citada, com quem escreveu, e conta na S3. Com a conta no fim, o card que o
    dono moveu não é entregue, e o histórico diz o que fazer.
  - Criado ou movido por agente: cartão com o texto inteiro na conversa dele (o CEO segue a S2). Não vale "próximas 5".
    Mudou o texto com o cartão aberto: pede de novo. `card_create` e `card_move` só respondem depois.
  - **O dono corrigir o texto de um agente não o torna dele** (Q7, M3): uma vírgula do dono não faz do pedido do agente
    uma ordem. O autor continua o mesmo, com "editado por você" (`touched`), chega citado e conta na S3. Só é do dono se
    ele apagar tudo e escrever de novo (a tela avisa quando o campo passou pelo vazio, `rewritten`).
  - Movido por automação, ou por agente dentro de uma: ninguém é acionado. "Conversa entre agentes" bloqueada no
    projeto também bloqueia a entrega feita por agente.
- **Continuar quando o limite renovar (S22, v1.8, `agents/limit-resume.ts`)**: só o dono liga, por conversa, na tela
  (nenhuma ferramenta tem o campo, nem para o CEO). Na hora dita, o app manda "Continue de onde parou" na mesma
  sessão, nunca a mensagem de novo, no máximo 2 vezes por mensagem do dono. Fica em `limit-resume.json`, com a conta.
  - A mensagem do app vai marcada (`byApp`): não vale como palavra do dono. Não zera a conta da S3, não leva relato ao
    CEO e não conta como envio das fixas. Se a resposta era a um agente, conta na S3; no fim da conta, pergunta.
  - App fechado ou computador dormindo na hora: pergunta. Cartão ou pergunta aberta: não marca. Automação: não vale.
  - Parou, escreveu, mudou o agente, "Parar todos" ou desligou a chave: cancela e diz.
  - Vários na mesma hora: um por vez, na ordem em que pararam; o próximo espera o anterior terminar.
- **Fixas uma vez por sessão (S27, v1.8, `agents/fixed.ts`)**: o texto inteiro vai no começo da sessão e de novo quando
  muda, quando a sessão reinicia, quando a conversa é compactada, dá erro ou é parada. Nas outras mensagens vai uma
  linha de lembrete. 10 mensagens com uma skill fixa de 16 mil caracteres: de 160.600 para 17.104 caracteres.
  - Só conta como enviado o que o app mandou numa mensagem do dono. Com a de outro agente as fixas vão, mas não
    contam; o texto dela e o relato ao CEO nunca são olhados para isso.
  - Tirou uma fixa: a próxima mensagem diz que ela não vale mais (`fixedSent` no registro lembra o que já foi).
  - Limite honesto: se a IA compactar no meio de uma resposta cuja mensagem levava só o lembrete, essa resposta
    segue com o que o resumo dela guardou; a seguinte já leva tudo.
- **Resumo em tempo real** (`agents/summary.ts`): depois de cada resposta (status idle,
  1,5 s de espera), o Claude Sonnet mais novo (apelido `sonnet`) com **esforço médio**
  (v1.7, escolha do dono) reescreve o resumo numa chamada separada, de até 5 minutos:
  `tools: []`, sem MCP, `settingSources: []`, `persistSession: false`. Vale também para
  conversas com o ChatGPT. Recebe o resumo atual, a última versão da IA (para ver o que
  você editou à mão; suas edições valem como decisões suas) e a conversa (até 60 mil
  caracteres, os mais recentes). Agrega, não recomeça.
- **Seções livres** (v1.7): a IA escolhe as seções e os blocos. Só "Decisões" (a segunda
  seção) e "Decisões repensadas" têm nome fixo. Ela mantém títulos, ordem e tipo de bloco;
  o app não reordena nada.
- **"Esta conversa" e "Projeto"** (v1.7, nos projetos, menos no painel do próprio CEO): "Projeto"
  mostra o resumo do CEO, com o mesmo painel e a mesma edição; mudar ali muda o dele. É o geral do
  projeto sem criar um segundo resumo, que gastaria limite a cada resposta e poderia contradizer o
  primeiro. Por isso ele só atualiza quando o CEO responde.
- As abas "Ver" e "Editar" saíram (v1.7): um clique edita o trecho, e o texto inteiro fica
  em "Mais opções". Um resumo por conversa, guardado em Markdown, como antes.

## Tamanhos que o dono ajusta (v1.8)

- **Campo de mensagem**: a borda de cima se arrasta (projeto e chats rápidos). Mínimo de duas linhas, máximo
  de metade da janela. Uma altura só para todas as conversas (`the-tree:composer-height`, em pixels).
  - A altura ajustada é o **máximo**: o campo cresce sozinho com o texto até ela, e depois rola. Sem
    ajuste, o máximo é a metade da janela.
  - Ao arrastar, o campo fica na altura escolhida até a mensagem sair; depois volta a seguir o texto.
- **Painel ao lado da conversa**: a divisória se arrasta. Guardado em % (`the-tree:chat-panel-width`), para
  acompanhar o tamanho da janela; o painel nunca fica tão estreito que as abas quebrem, nem a conversa some.
- Duplo clique volta ao padrão; com o foco na borda, as setas do teclado também movem. O arrasto parte
  sempre do tamanho que está na tela (`ui/ResizeHandle.tsx`); os limites são do CSS, por tokens.

## O resumo como painel (v1.7)

- **A tela desenha; o guardado continua sendo Markdown** (`components/summary/`). `parse.ts`
  lê o texto em blocos com a posição de cada um; editar troca só aquele pedaço (`edits.ts`)
  e o resto fica igual, letra por letra. Por isso não usa a leitura do chat
  (`Markdown.tsx`, que não mudou e continua mostrando `grafico` e `prompt` como código).
- **Regra S9, o painel só desenha.** Lista fechada de 13 blocos (seção, texto, campo, lista,
  lista de marcar, tabela, `numeros`, antes e agora, `prompt`, aviso/risco, `progresso`,
  `grafico`, linha); o resto vira texto em caixa cinza. Sem `dangerouslySetInnerHTML`: HTML
  aparece escrito, imagem vira "[imagem: descrição]", link só http e https e só com clique.
  Botão nascido do texto só copia, abre link ou edita o resumo: nunca envia mensagem, aciona
  ferramenta ou muda configuração. Os botões fixos da barra são do app, não do texto.
- **Copiar não leva o que não se vê**: com o texto cortado, o primeiro clique em "Copiar" só
  abre o texto; caracteres invisíveis e de inversão saem da tela e da cópia. "Copiar o
  resumo" é a exceção: copia o Markdown igual ao guardado, que é o que os agentes leem.
- **Gráficos** (`Charts.tsx`) são SVG do app, a partir de números no formato brasileiro.
  Dado que não é número, data inexistente ou linha solta: tabela com tudo o que foi escrito
  e um aviso. O app não adivinha nem descarta pontos.
- **Quebra de linha dentro de célula** é gravada como `<br>`, o único jeito que uma tabela
  Markdown aceita; só nas células ela vira quebra. No resto, `<br>` aparece escrito.
- **Você e a IA ao mesmo tempo** (`shared/summary.ts`): cada edição guarda as linhas antes e
  depois. Quando a IA termina, suas mudanças entram na versão nova se o trecho estiver lá
  igual e uma única vez. Se uma não couber, vale o seu texto inteiro e a IA refaz uma vez,
  5 s depois da última edição. Com uma caixa aberta, a versão nova espera. A versão
  descartada não fica como "última da IA", senão ela acharia que você apagou as novidades.
- **50.000 caracteres**: passou disso, a gravação é recusada com aviso (antes cortava sem
  avisar). Vale para a edição e para a IA (fica o resumo anterior). Sua edição só é dada como
  salva depois de o arquivo ser gravado; se falhar, a caixa continua aberta com o texto.
- Seções abertas ou fechadas: `localStorage` (`the-tree:summary-sections`), por conversa e
  pelo nome da seção. Até 6 seções começam abertas; com mais, só a primeira, "Decisões" e as
  que têm pendência por marcar.
- **`--simular-resumo=<arquivo.json>`** (`agents/summary-sim.ts`), só em desenvolvimento:
  resposta, demora, erro, limite e falha ao gravar; registra o pedido e os tokens de cada
  chamada.
- **Bloco grande na caixa "Editar o texto inteiro"** (`lib/fastInsert.ts`): texto de 50 linhas ou mais que
  chega como digitação (ditado, automação) entra de uma vez. O Chromium põe linha por linha e refaz a conta
  a cada uma: 1.300 linhas levavam 14 s e agora levam 80 ms. Colar segue outro caminho e já era rápido.

## Quanto tempo a resposta vai levar (v1.7)

- Uma linha do app abaixo da barra do painel: a faixa prevista e quanto já passou; no fim,
  quanto levou contra o previsto. Com a linha fora da vista, a versão curta vai para o
  cabeçalho, só durante o trabalho. Nada na lista de agentes, nas abas ou nos avisos.
- **É só conta**, sem IA: olha as últimas respostas parecidas (a conversa com o mesmo modelo
  e esforço → a conversa → o computador com a mesma IA, modelo e esforço → o computador). Com
  menos de 5, não há previsão: "Ainda estou aprendendo". De 5 a 9, vai do menor ao maior
  tempo; com 10 ou mais, de 15% a 85%, com as novas pesando mais; no máximo 30. Todos os
  números ficam com nome no começo de `shared/timing.ts`.
- **Sempre uma faixa**, arredondada para fora; a arredondada vale para tudo (tela, "passou do
  previsto" e acerto), em minutos inteiros. A previsão é feita ao enviar e não muda no meio.
- **O relógio** (`main/agents/timing.ts`) começa no envio, conta o "Iniciando…", e para
  enquanto houver pedido ou pergunta sem resposta e com o computador suspenso.
- **Só a resposta que chegou ao fim ensina.** Parar, erro e limite de uso mostram o tempo sem
  comparar e não são guardados. "Não enviada", agente trocado ou app fechado: nada.
- **O que é guardado** (`response-times.json`): código da conversa, IA, modelo, esforço,
  quantidade de caracteres, hora do fim, segundos, faixa prevista e se acertou. **Nunca**
  texto, nome de projeto ou de agente. O arquivo não sai do computador, nenhuma ferramenta de
  agente o lê e a linha não entra no resumo.
- **Antes de enviar (v1.8)**: meio segundo sem escrever, e aparece "cerca de 4 min" embaixo do campo: o tempo do
  meio das mesmas respostas parecidas. Um número só, porque é uma ideia; a faixa vem ao enviar. Nada é guardado
  nessa hora, nenhuma IA é chamada e o envio não muda.
- **Só informa**: passar do previsto não avisa, não para o agente e não usa cor de alerta.
- Arquivo que não abriu não é sobrescrito: a tela fica "aprendendo", sem erro. Excluir uma
  conversa mantém os números dela, que servem ao computador inteiro.
- `--simular-tempos`, `--simular-relogio` e `--simular-falha-tempos` (`agents/timing-sim.ts`):
  só em desenvolvimento e nunca na pasta de dados de verdade; gravam em
  `response-times-simulado.json`.

## Perguntas com opções (v1.2)

- O AskUserQuestion do Claude chegava como pedido de autorização e o **bypass o
  aprovava sozinho**, sem a pergunta aparecer. Agora `canUseTool` desvia o
  AskUserQuestion para um evento `question` (cartão com opções, "Outra resposta",
  várias quando `multiSelect`); a resposta volta em `updatedInput.answers` (pergunta →
  resposta, várias separadas por vírgula). Fechar sem responder = `deny` com uma
  mensagem para o agente seguir sozinho. O bypass nunca responde perguntas.
- Codex: `item/tool/requestUserInput` vira o mesmo cartão (resposta
  `{ answers: { id: { answers: [...] } } }`; perguntas `isSecret` não ficam no
  histórico). O recurso ainda é experimental e desligado no Codex por padrão: não
  testado de ponta a ponta.
- Em automações, perguntas são fechadas sem resposta na hora (ninguém para responder).

## Erros dos agentes (v1.8)

- O dono nunca lê o erro cru do Claude Code ou do Codex: `shared/agent-errors.ts` o troca por uma frase em
  português com o que fazer. Vale na conversa, no aviso do Windows, no resumo e nas automações.
- Motivo que o app não conhece aparece entre aspas, como veio, sem os códigos em volta. Se o agente não disse
  o motivo ("unknown" e nada mais), a frase diz isso. Porquê: um motivo inventado mandaria o dono mexer no
  lugar errado.
- O Claude Code manda o código e, como texto da resposta, o motivo de verdade: os dois são lidos.
- O aviso de limite de uso continua sendo o da S6, com a hora em que renova.

## Modelos sempre atualizados (v1.6)

- Pedido do dono: os menus mostram sozinhos os modelos mais novos do Claude e do
  ChatGPT, sem uma versão nova do app a cada lançamento.
- **Catálogo** (`agents/catalog.ts`): Claude = `supportedModels()` do Agent SDK (sessão
  sem mensagem, fechada logo); ChatGPT = `model/list` do Codex (paginado). Guardado em
  `models.json`, lido de forma síncrona ao abrir (antes de qualquer conversa, para um
  modelo escolhido não cair no padrão) e consultado 15 s depois de abrir e a cada 6 h.
  Mudou: grava e avisa a tela (`agents:catalog`); a tela aplica com `setCatalog` e
  redesenha (`App`). A tela também lê o catálogo antes de desenhar (`main.tsx`).
- **Atuais × antigos**: no Claude, os apelidos (`opus`, `sonnet`, `fable`, `haiku`)
  apontam para o mais novo de cada família = atuais; versões anteriores ficam com
  `recent: false` (aceitas, mas só aparecem no menu de quem já usa: `menuModels`). No
  ChatGPT, os não ocultos são os atuais. Rótulos: o nome do Claude Code ("Opus 5.6");
  no Codex, "GPT-6.3-Astra" vira "6.3 Astra".
- **Padrões**: Claude = o mais novo da família que o Claude Code recomenda (ele pode
  recomendar o Opus 5.5 com o 5.6 já lançado; o dono quer o novo) + Alto; ChatGPT = o
  `isDefault` do Codex + Médio. Esforços = os que os modelos atuais aceitam (entraram
  Máximo, e Ultra no ChatGPT).
- **Por que atualizar o Claude Code**: a lista do Claude vem embutida no executável (o
  SDK 0.3.331 não conhecia o Opus 5.6; o 0.3.356 sim). O Codex busca a lista na
  internet, então não precisa. O Claude Code instalado no PC do dono (`~/.local/bin`)
  estava ainda mais velho: não serve de fonte.
- **Atualizador** (`agents/engines.ts`): confere no npm
  `@anthropic-ai/claude-agent-sdk-<plataforma>/latest`; mais novo que o em uso: baixa o
  .tgz, confere o `integrity` (sha512), extrai só `package/claude.exe` (leitor de tar
  próprio) para `<dados>/engines/claude/<versão>`, testa (`--version` e lista de
  modelos) e só então grava `engines/claude.json`. Falha = continua o de antes. O SDK
  (JS) do app fica o mesmo e usa o executável novo por `pathToClaudeCodeExecutable`
  (conversas, resumo, contas); conferido: SDK 0.3.331 + Claude Code 2.1.356 conversa
  normal. Versões antigas são apagadas na consulta seguinte.
- O resumo em tempo real usa o apelido `sonnet` (acompanha os lançamentos).

## Medidor de uso (v1.7)

- Rodapé fixo do menu lateral, uma linha por conta: percentual **usado** da janela mais
  cheia e quanto falta para renovar (o dono quer só isso; tokens as contas não informam).
  No empate, a janela que demora mais. No Claude entra também a semana de cada modelo:
  sem ela, o limite de um modelo acabaria com o medidor mostrando folga. Não é botão, sem
  barra nem gráfico. Escolha da janela, tempos e textos em `shared/usage.ts` (puro).
- **Falha nunca mostra erro nem 0% inventado**: vira "sem dado". Leitura com mais de 1 h,
  ou de janela que já renovou, também. Conta desconectada some.
- **De onde vem**: Claude, a consulta do `/usage` no Agent SDK
  (`usage_EXPERIMENTAL_...`, com `skipBehaviors`; sem isso leva mais de 10 s). É
  experimental: tudo que depende do formato fica em `main/usage/claude.ts`. ChatGPT,
  `account/rateLimits/read` do Codex. Sem internet o Claude Code devolve o último valor
  guardado como se fosse novo: só vale a resposta com a lista `limits`. Nenhuma gasta limite (não vai mensagem ao modelo).
- **Quando lê** (`main/usage/service.ts`): ao abrir, depois de cada resposta (conversa e
  automação), ao entrar ou sair de uma conta e a cada 5 min **com a janela à vista**;
  escondido na bandeja, não lê, e ao voltar lê na hora. Usa uma conversa já aberta; sem
  nenhuma, inicia o agente por um instante só para perguntar.
- Limite atingido **sem hora de renovar** também leva o medidor a 100% na hora, sem hora ao
  lado (não se sabe qual limite foi), até a próxima leitura da conta dizer o valor real.
- **Limite atingido na conversa**: mesmo texto para as duas IAs, com a hora de renovar e
  "mande continuar". No Claude a hora vem do `rate_limit_event`; no Codex, de uma leitura
  na hora do erro (`usageLimitExceeded`). O resumo em tempo real, que é sempre do Claude,
  tem o próprio aviso.

## Conversas (aba Agentes)

- **Gemini removido na 1.2** (decisão do dono: trabalhar só com Claude e ChatGPT).
  Saíram o adaptador, a tela da chave, os pacotes `@google/gemini-cli` e
  `@agentclientprotocol/sdk`. Dados antigos não são apagados: conversas com o Gemini
  ficam no arquivo mas não aparecem (`manager.list` filtra por `isKnownAgent`); passos
  de automação com ele mostram o problema "escolha o Claude ou o ChatGPT" e não rodam.
  A chave antiga do Gemini é apagada do cofre ao abrir o app (`removeRetiredSecrets`).

- Um projeto tem várias conversas, cada uma com um agente; renomear, reordenar
  (arrastar) e excluir.
- Seletores de **Modelo** e **Esforço** no cabeçalho, salvos por conversa; valem a
  partir da próxima mensagem, sem reiniciar o agente.
- **Bypass** no cabeçalho: aprova sozinho os pedidos de autorização daquela conversa,
  menos os que só o dono responde (`ownerOnly`, ver "CEO do projeto").
- Links e caminhos `.md/.mdx` nas respostas (link, texto solto ou `código`) abrem um
  **leitor formatado** à direita da conversa: cabeçalho `---` vira lista de campos;
  em MDX somem imports, exports e tags de componentes; links entre arquivos navegam
  no leitor com "voltar"; âncoras rolam até o título. O `urlTransform` do
  react-markdown precisa manter caminhos `C:\...`, senão o link fica vazio.
- **Hora das mensagens** (v1.8): mensagem, resposta, nota e erro guardam `at`. As de antes não têm, e a
  tela ainda não mostra.
- **Texto não enviado não se perde** (v1.7, projetos e chats rápidos): texto da caixa,
  skills escolhidas e anexos já copiados ficam por conversa em `drafts/<projeto>.json`
  (`agents/drafts.ts`). Some ao enviar, ao apagar o texto, ao excluir a conversa e ao
  remover o projeto; fechar a aba do projeto não apaga. Fora do arquivo da conversa
  para não regravar o histórico inteiro a cada pausa na digitação; fora do
  `localStorage` porque só o processo principal confere skill e anexo no disco. A tela
  manda cada mudança na hora e só a gravação espera meio segundo (skill e anexo não
  esperam), então sair do app grava tudo sem depender da janela. Ao voltar, skill ou
  anexo que sumiu do disco sai com um aviso e o texto fica.
- **Cartão de pergunta preenchido pela metade** (v1.7): opções marcadas e "Outra
  resposta" ficam no mesmo arquivo até responder ou fechar. Ao sair do app a pergunta é
  cancelada, como antes, e o cartão mostra "Você tinha marcado / escrito" para copiar
  (`partial` no item). Resposta de pergunta sensível (`secret`) **nunca** é guardada:
  fica só no componente, e o processo principal também a descarta.
- **A tela acompanha qualquer conversa** (T2, v1.7), mesmo quando quem mandou a mensagem foi
  o app: só o processo principal grava, inicia o agente e envia, sempre por
  `AgentManager.dispatch`. Ele marca a conversa como ocupada antes de qualquer `await`, para
  dois envios ao mesmo tempo não iniciarem dois agentes. A tela recebe tudo por
  `conversations:update` (evento do agente, item, situação), pelo id da **conversa**, com um
  número que cresce (`seq`). Abrir uma conversa pede o retrato dela (`conversations.open`:
  itens, situação e o `seq` daquele instante) e aplica só o que veio depois: por isso dá para
  abrir no meio de uma resposta sem perder nem repetir texto.
- **Leitura do arquivo de conversas** (`history.ts`): uma por vez em cada projeto
  (`loading`). Com duas ao mesmo tempo, a que terminava por último punha a versão do disco
  por cima do que já tinha mudado. Depois de um `await`, use `cached`, não o que `load`
  devolveu.
- **"Não enviada"** (v1.7): a mensagem é gravada na conversa **antes** de o agente iniciar
  (`AgentManager.dispatch`, campo `unsent`) e só vira mensagem normal quando chega ao
  agente. Qualquer falha antes disso (agente não
  inicia, skill ou anexo sumiu, app fechado no meio) a deixa "Não enviada", com "Tentar de
  novo" (a mesma, sem duplicar; vai para o fim da conversa) e "Editar" (volta para a caixa;
  desabilitado com a caixa ocupada). O motivo aparece embaixo e não fica no histórico.
  No Claude, a fila do SDK aceita mensagem mesmo sem processo: `send` espera o primeiro
  sinal de vida do Claude Code (`ready`). Não enviadas ficam fora do resumo.
- **Sinais de cada conversa** (v1.7, `agents/activity.ts` no main, `shared/activity.ts`):
  lista de agentes e chats rápidos mostram "trabalhando" (o ponto pulsa; iniciar já
  conta), "Espera você" (texto, ponto parado), resposta nova (ponto de destaque) e parou
  com erro (ponto vermelho; limite e falha ao enviar contam). São duas informações
  separadas: o que acontece **agora** (`live`) e o que **não foi visto** (`unseen`).
  "Espera você" vem dos cartões sem resposta: só some ao responder. O que não foi visto
  some ao abrir a conversa com a janela em uso. A aba do projeto mostra um sinal só, o mais
  urgente (esperando, erro, resposta nova, trabalhando), e a dica conta os agentes.
- **Visto ou não visto** fica em `unseen.json`, à parte: no arquivo das conversas, a aba de
  um projeto teria de carregar o histórico inteiro dele ao abrir o app para mostrar um ponto;
  no `localStorage`, o processo principal (que decide e avisa) não o veria.
- **Avisos do Windows das conversas** (v1.7): terminou, espera autorização, fez uma pergunta
  ou parou com erro, **só com a conversa fora da vista** (outra tela, janela escondida ou
  minimizada, outro programa em uso). Não avisam: pedido aprovado pelo bypass (só o fim),
  Parar clicado pelo dono e o resumo automático. Um por conversa: o novo tira o anterior, e
  abrir a conversa tira o dela. Clicar traz o app para a frente, na conversa e no fim dela;
  se ela foi excluída, abre a lista de agentes do projeto. Texto de até 100 caracteres, sem
  Markdown. Fechar a aba do projeto não para o agente nem os avisos. Sem som próprio nem
  central de avisos.
- **Motivo de "Não enviada" em português** (v1.7): a pasta do projeto é conferida antes de
  iniciar o agente (`workFolder`: o Claude Code dizia que faltava um "native binary"), e um
  Claude Code antigo demais para receber os MCPs pela entrada do processo diz para atualizar
  o app (`failureText`, em `claude.ts`).

## Esperando você (v1.8)

- Etiqueta na barra de título, antes dos botões da janela: "2 esperam você" em cor de atenção;
  sem ninguém esperando, "1 resposta nova" discreta; sem nada, some. Conta todos os projetos e
  os chats rápidos: pergunta, pedido de autorização e aprovação de automação.
- **A lista só leva ao lugar.** Não se responde, autoriza nem aprova por ela, nem se mostra o
  que foi pedido: a decisão é tomada na conversa, com o cartão inteiro à vista. Há teste que
  confere o que a tela da lista pode chamar (`tests/esperando.test.ts`).
- O pedido mais antigo de cada conversa vai junto dos sinais (`wait` em `shared/activity.ts`),
  com o horário (`at`) guardado no cartão desde a 0.1.8. Sem horário, a linha fica no alto,
  sem tempo. A espera mais antiga vem primeiro; a resposta nova, a mais recente primeiro.
- Mensagem de outro agente, agente novo e erro continuam só nos sinais, fora da lista.

## Pesquisar conversas (v1.8)

- "Pesquisar" no alto do menu lateral ou Ctrl+K. Procura no nome e no texto das conversas
  de todos os projetos (abertos ou não) e dos chats rápidos, a partir de 2 letras, sem
  diferença de maiúscula nem de acento.
- **Só entram dois tipos de item**: o que o dono escreveu e as respostas do agente
  (`src/main/agents/search.ts`). Perguntas, autorizações, uso de ferramenta, notas, erros e
  mensagens de outros agentes ficam de fora por construção. Resposta secreta nunca aparece,
  nem na contagem.
- É **só da tela**: nenhuma ferramenta de agente pesquisa (há teste), nada sai do computador
  e o que foi pesquisado não é guardado.
- A tela pergunta a um projeto por vez, para os resultados entrarem conforme chegam. Projeto
  fechado é lido à parte e o texto fica na memória só por 2 minutos sem uso.
- O clique num trecho abre a conversa nele, realçado por 2 segundos; o clique no nome abre no
  fim. Quem leva é `src/renderer/src/lib/jump.ts`, o mesmo de "Esperando você".

## Chats rápidos

- No menu lateral, abaixo de Conectores: linha divisória, "Chats rápidos", a lista e
  um "+" que pergunta o agente. Servem para dúvidas e tarefas fora dos projetos.
- São conversas normais (modelo, esforço, bypass, "/" com skills globais, anexos) do
  projeto interno `__quick`; o agente trabalha em `<dados>/quick-chats`.
- O nome vem da primeira mensagem (até 40 caracteres) enquanto for o automático
  ("Claude 2"); renomear com duplo clique ou lápis, excluir pela lixeira.

## Anexos no chat

- Colar (Ctrl+V, inclusive prints), arrastar para a caixa ou clipe (seletor do
  Windows, vários arquivos). Miniatura para imagens, cartão com nome para o resto.
- Cada anexo é copiado para `attachments/<uuid>/`. Imagens (png, jpg, gif, webp) vão
  como imagem de verdade: Claude em bloco base64, Codex como `localImage`. Todos os anexos também vão listados com o caminho
  no fim da mensagem, para o agente abrir (ex.: PDF).
- O Claude lê sem pedir **só os arquivos anexados na própria conversa** (regra S1): o `canUseTool`
  aprova o `Read` desses caminhos (`isOwnAttachment` no manager). Qualquer outro caminho da pasta, e
  buscar ou listar dentro dela, cai no cartão normal, e com bypass segue como qualquer arquivo. **Não
  volte a usar `additionalDirectories`**: a pasta é uma só para o app, e liberada inteira qualquer agente
  lia os anexos dos outros projetos. O histórico guarda os anexos na mensagem do usuário.
- **Anexos sem uso saem do disco** (v1.8, `attachments/cleanup.ts`): um minuto depois de abrir, o app apaga
  a cópia que nenhum arquivo dele cita (conversa excluída, anexo tirado da caixa antes de enviar). Como é
  sem volta, na dúvida fica: só pastas criadas pelo app, paradas há uma semana, sem citação em duas leituras
  seguidas; um arquivo que não dá para ler cancela a limpeza. O original no computador nunca é tocado.

## Skills

- Uma skill é uma pasta com `SKILL.md` ou um `.md` solto. O app guarda **só o
  caminho** e lê o conteúdo na hora de usar (editar o arquivo vale na próxima
  mensagem).
- **Globais** (menu Skills) valem em qualquer projeto; **locais** pertencem a um
  projeto. Uma global pode ser "trazida" para a aba Skills de um projeto (importação).
- Adicionar uma pasta sem `SKILL.md` mas com subpastas que têm (ex.: `~/.claude/skills`)
  adiciona uma skill por subpasta. Escolher um `SKILL.md` vale pela pasta dele.
- Na conversa, digitar **"/"** abre o menu com as skills do projeto e todas as globais;
  locais de outros projetos nunca aparecem e o main recusa se pedirem.
- A skill vai **junto da mensagem** (texto injetado por `skills/prompt.ts`), não pelo
  mecanismo nativo de cada agente: assim funciona igual nos três. O histórico guarda só
  a mensagem do usuário e os nomes das skills.
- A pasta `.claude/skills` de um projeto **não** é detectada sozinha (pendência
  conhecida; o usuário adiciona pelo botão "Pasta").
- **Estúdio (S24, v1.8)**: "Criar com IA" e "Melhorar" (menu Skills e aba do projeto), em `skills/studio.ts` e
  `SkillStudio.tsx`. A IA (Claude, `agents/alone.ts`: sem ferramenta, MCP, configuração nem sessão, em pasta
  vazia) só devolve nome, descrição e texto; o que ela disser de arquivo não é lido. O ChatGPT não entra: lê o disco.
  - Quem escolhe o arquivo é o app: do projeto em `.claude/skills/<nome>`, de todos os projetos em
    `<dados>/skills/<nome>` (e não em `~/.claude/skills`, para não mudar o Claude Code fora daqui). Nome repetido
    ganha número. `.claude` que aponta para fora do projeto é recusada.
  - Gravar passa sempre pelo antes e depois, com o que não se vê escrito (`\u{200b}`) e contado. A tela devolve o
    arquivo que ela mostrou (`seen`); se já é outro, não grava e mostra de novo. Grava no arquivo de origem e só
    troca o que mudou: o resto do cabeçalho fica.
  - A tela diz quem usa (projetos, agentes, automações) e avisa quando algum agente tem bypass. Skill usada numa
    automação com chamada de fora ligada: mudar o texto pausa a chamada (S15).
  - **`skill_create` de agente que não é o CEO pede cartão** com o arquivo inteiro, citado; o bypass não o aprova. A do
    CEO entra e deixa nota com o texto. Automação não cria skill. Limite honesto: quem tem bypass continua podendo
    escrever o arquivo pelas ferramentas dele; o que o cartão impede é entrar na aba Skills sem o dono ver.

## Automações (aba Automações do projeto)

Decididas com o dono numa conversa longa; estas são as escolhas dele:

- **Motor próprio dentro do app** (Node), em vez de n8n, Python ou serviços na nuvem:
  os agentes da automação usam a assinatura do Claude Code/Codex e a pasta do projeto.
- **Visual**: quadro estilo canvas (arrastar o fundo, roda para rolar, Ctrl+roda e
  botões para zoom). **Os elementos não se arrastam**: layout automático de cima para
  baixo, feito com flexbox; "se" abre dois caminhos lado a lado ("Sim"/"Não"), loop é
  uma caixa tracejada em volta do corpo. O "+" entre passos insere; clicar abre o painel
  lateral. Mudanças são salvas sozinhas (500 ms).
- **Gatilho**: manual, uma vez (data+hora), todo dia, toda semana (dias), todo mês
  (dia; 29–31 viram o último dia em meses curtos). Horário do relógio do Windows.
- **Passos**: agente (conversa temporária), variável, se/senão (aninhável), loop
  ("para cada item" ou "repetir N vezes", máximo 10.000), enviar e-mail, aprovação
  humana, resultado final (texto, lista, link ou arquivo).
- **Sem loop "enquanto"** (decisão do dono: risco de rodar para sempre).
- **Condições e valores em JavaScript puro**, com autocompletar (CodeMirror): sugere
  as variáveis visíveis no passo (`scopeAt`) e, depois do ponto, os métodos do tipo da
  variável (lista → `find`, `findIndex`...). Cada variável tem tipo declarado
  (texto, número, sim/não, lista, objeto). Em textos usa-se `{{expressão}}`. O código
  roda isolado, com limite de 2 s por trecho (S20, abaixo).
- **S20, código isolado** (v1.8, `automations/isolation.ts`). Todo código, inclusive condições e
  `{{expressões}}`, roda numa página invisível do Electron com sandbox: sem Node, sem preload, sem disco,
  sem rede, sem permissões e sem janelas (nem aviso, nem imprimir). Uma por execução, com processo e sessão só dela.
  - **Sem exceções na 0.1.8.** Código que lia arquivo ou chamava site (só dava pela fuga do `vm`) para
    de funcionar: o caminho é um passo de agente.
  - **Não abriu? O passo falha.** Nunca volta ao modo antigo, nem com `--no-sandbox`.
  - Tempo (2 s por trecho), memória (512 MB) e tamanho da resposta (5 milhões de letras) são cortados
    **de fora**: a página é destruída. Cancelar a execução também a destrói na hora.
  - Só texto volta, e o app o lê como JSON. Data vira texto e `undefined` vira vazio, como antes.
  - Cada trecho roda num quadro novo, para um não atrapalhar o outro **sem querer**. Não é barreira dentro da
    mesma execução: um trecho mal-intencionado alcança o seguinte. Por isso o e-mail começa em página nova.
  - É uma `WebContentsView` solta, não uma janela: os avisos do app vão para todas as janelas
    (`broadcast`) e levam dados dos projetos.
  - O processo é posto na prioridade comum do Windows. Página que ninguém vê nasce na mais baixa, e com
    o computador ocupado um `1 + 1` passava dos 2 s.
  - Fecha antes de um passo de agente (que pode levar uma hora) e abre outra depois.
  - **Uma página fica pronta de antemão** enquanto roda uma automação com código, e por mais 1 minuto
    (`keepReady`). Tem as mesmas conferências, nunca rodou nada e serve a uma execução só. Medido em 30
    aberturas: de 137 para 18 ms no comum e, com o processador cheio, de 389 para 16 ms (a pior, de 858 para
    138). O limite de 15 s para abrir não mudou, e o modo antigo não voltou.
  - Protege do **código**. O passo de agente continua com bypass.
  - `npm run teste:fuga` roda os ataques nos dois jeitos e mostra a tabela. Mudou `isolation.ts` ou a
    versão do Electron? Rode.
- Variáveis de sempre: `agora` e `execucao` (`id`, `gatilho`, `automacao`).
- Passo agente com saída tipada: o prompt pede um bloco ```json no fim e o motor lê o
  último bloco; se não vier válido, o passo falha.
- **Agentes de automação rodam sempre com bypass.** Por isso um agente que não é o CEO pede ao
  dono para criar, mudar ou rodar uma que tenha passo de agente (S12), código (S13) ou e-mail (S14), e
  para apagar qualquer uma.
- **Erro: para tudo e avisa.** Execuções que falharam ou aguardam aprovação e ainda
  não foram vistas geram uma **bolinha** na aba Automações, em "Execuções" e na
  lista; abrir a execução a marca como vista.
- **Disparo com outra execução em andamento: entra na fila** (uma por automação; uma
  aprovação pendente também segura a fila).
- **Aprovação humana expira em 2 dias** (vira "Aprovação expirou"). A posição é
  gravada (`resume.position`), então a aprovação sobrevive ao app fechar, inclusive
  dentro de loops e "se".
- **Limite de 20 e-mails por execução** (destinatários somados).
- **Orientação ao rodar e aprovação com duas saídas (N3 e N4, regra S16, v1.8)**:
  - "Rodar agora" abre uma caixa com texto opcional (até 4.000 caracteres; passou, não roda, nunca
    corta). O texto fica em `run.guidance`, com quem escreveu, e na variável `orientacao`.
  - Vai a **todos** os passos de agente num bloco citado com código sorteado
    (`automations/guidance.ts`), posto pelo motor. Passo que já usa `{{orientacao}}` não o recebe de
    novo: a variável vira o bloco ali. Variável feita a partir dela (`givenNames`) também entra citada.
  - Nunca é destinatário: `flowProblems` barra o uso no "Para", e o motor recusa um endereço que só
    apareça na orientação ou no motivo, mesmo vindo pela resposta de um agente. Falha para o lado
    seguro: se o endereço também vier de outro lugar, precisa estar escrito no passo.
  - De agente (`automation_run`, campo `orientacao`): texto inteiro no cartão. Do CEO: na nota.
  - Aprovação: "Aprovado" segue para baixo; "Rejeitado" (`ApprovalStep.rejected`) roda o ramo e a
    execução termina ali, como "Recusada" (o card vai para a coluna de falha, como antes). Ramo vazio
    ou ausente encerra na hora. O motivo fica em `motivo`. Só a tela decide.
  - Automação antiga que já tinha variável `orientacao` ou `motivo` continua dona dela
    (`givenTexts`): o app não escreve por cima.
  - Passo com passos dentro: tudo o que percorre o fluxo usa `childrenOf`. Um ramo esquecido
    escaparia das regras S12 a S14.
- **Horário perdido** (app fechado/PC desligado ou dormindo): por automação, "rodar
  assim que o app abrir" (padrão) ou "pular". Atraso acima de 2 min conta como perdido.
  O agendador confere a cada 30 s e ao voltar da suspensão; mudar o gatilho ou religar
  "rearma" a partir de agora (`armedAt`), sem disparar por horário já passado.
- Execução guarda uma cópia do fluxo: editar a automação não muda o histórico.
  Execução que estava rodando quando o app fechou vira "falhou".
- Avisos do Windows: falha, aprovação pendente, expiração e conclusão de execuções
  agendadas; clicar abre a execução.

## MCP, Modelos de IA e Conectores (três menus, mesmo jeito de usar)

- Menu lateral, nesta ordem (pedido do dono): Projetos, Skills, **MCP**, **Modelos de
  IA**, **Conectores**. MCP (`McpScreen.tsx`) tem só os MCPs cadastrados; Modelos de
  IA, Claude e ChatGPT; Conectores, Gmail, Google Maps, Navegador e os que vierem.
- Os três usam o molde `components/connections/ConnectionsPage.tsx`: cartões (logo,
  conta, ações, editar, excluir) e um botão "Adicionar…" que abre uma janela com as
  abas "…adicionados" (Editar conexão / Remover conexão) e "Novos…" (Conectar). Com
  `addView`, o botão abre direto um formulário (MCP, que só tem um tipo). Logos em
  `components/ui/Logo.tsx`, cores em tokens `--color-brand-*`.
- **Menus de novo agente só listam agentes prontos** (pedido do dono, v1.2): conta
  conectada (Claude, ChatGPT). Vale para "Novo agente", "Novo
  chat rápido", a tela vazia do chat rápido e o passo de agente das automações (que
  mantém o agente já escolhido no passo). O status fica em `hooks/useReadyAgents.ts`,
  lido ao abrir o app e conferido de novo ao abrir um menu (no máximo 1 vez por minuto,
  porque o Codex leva uns 15 s); conta que não deu para conferir continua aparecendo.
- Menus suspensos dentro de painéis com rolagem usam `ui/FloatingMenu.tsx` (desenhado
  no `<body>`, posição medida do botão): o menu lateral e a lista de agentes cortavam
  o menu pela borda.

### Modelos de IA

- **Claude e ChatGPT** não têm login próprio no app: usam a conta do Claude Code e do
  Codex do computador. Conectar = `claude auth login` / `account/login/start` (abre o
  navegador; o link também aparece na tela). Remover = logout, que vale para o
  computador inteiro (a tela avisa).
- Status do Claude: lido dos arquivos do Claude Code (`~/.claude/.credentials.json` só
  para saber se há login, e o e-mail de `~/.claude.json`), porque
  `claude auth status --json` leva de 15 s a mais de 1 min fora de um terminal. O CLI
  só é chamado se os arquivos não existirem, sempre com a entrada (stdin) fechada.
  Status do ChatGPT: `account/read` do Codex app-server (uns 15 s).

### Conectores

- **Google Maps e Navegador viram ferramentas dos agentes.** `tools/server.ts` é um
  servidor MCP mínimo dentro do app (HTTP só em 127.0.0.1, caminho com código
  aleatório por abertura, recusa `Origin` e outro `Host`). `claude.ts` passa ele em
  `mcpServers` (com `allowedTools: ['mcp__the-tree']`, sem pedir autorização) e
  `codex.ts` em `config` do `thread/start` (`mcp_servers.the-tree.url` e
  `default_tools_approval_mode = approve`). Só entra se algum conector de ferramenta
  estiver ligado; a lista de ferramentas é montada a cada pedido.
- Estado em `tool-connectors.json` (`tools/state.ts`, gravações em fila); chave do
  Google Maps no cofre (`connector:google-maps`).
- **Google Maps**: Places API (New) com a chave do dono (cobrada pelo Google).
  Ferramentas `places_search` (várias consultas por pedido) e `place_details`. Os nomes
  dos campos (`place_id`, `rating`, `rating_count`, `phone_number` sem espaços,
  `reviews`) seguem o que a skill de prospecção dele espera. "Testar" faz uma pesquisa
  sem avaliações (a mais barata).
- **Navegador**: um só desde a 0.1.8, no Chrome do computador (ver "Navegador (S18)"). O navegador
  comum do Electron (`browser_open`, `browser_screenshot`, `tools/browser.ts`) saiu por decisão do
  dono; quem ainda chama recebe uma frase mandando usar `web_open` (`GONE` em `tools/server.ts`).
- Na conversa, as ferramentas aparecem como "Google Maps" e "Navegador"
  (`treeToolLabel` em `agents/describe.ts`).
- **Gmail**: e-mail SMTP (smtp.gmail.com:587 STARTTLS + **senha de app**, que exige
  verificação em duas etapas). Pode haver vários; o passo de e-mail escolhe qual.
  Conectores SMTP antigos que não são Gmail continuam aparecendo e editáveis.
- Senha digitada pelo usuário, guardada em `secrets.ts`, nunca devolvida. "Testar"
  envia um e-mail para o próprio endereço do conector.
- Servidor SMTP em `localhost` pode ser sem TLS (útil para teste); externos exigem TLS.
- A API oficial do Gmail (OAuth) foi descartada por exigir projeto no Google Cloud.

### MCPs cadastrados (v1.2)

- **Decisão do dono: dentro do The Tree só valem os MCPs cadastrados no The Tree.**
  Nada do Claude Code (`~/.claude`, `.mcp.json`, plugins, conectores da conta claude.ai)
  nem do Codex (`~/.codex/config.toml`, plugins, apps). Sem importação dessas fontes.
- Tela própria no menu lateral, "MCP" (`McpScreen.tsx`), separada de Conectores a
  pedido do dono; formulários e teste em `connections/McpForm.tsx`.
- 1.2: só MCP local (comando) e remoto com chave (endereço + cabeçalhos); sem OAuth.
  "Instalar pelo link com um agente" fica para a 1.3: o formulário aceita rascunhos
  prontos (`McpAddView initial`) e `shared/mcp.ts` tem `parseMcpConfig`.
- Entrada: colar a configuração (`mcpServers`, `servers`, servidor sozinho, trecho
  `"nome": {...}`; `type`/`transport` stdio/http/streamable-http/sse) ou preencher à
  mão. Valores de exemplo (`${X}`, `<sua-chave>`, `YOUR_API_KEY`...) viram campo vazio
  destacado. Nome interno: a-z, 0-9, "-", "_", único, `the-tree` e `the-tree-web`
  reservados.
- Dados: `mcp-servers.json` sem segredos (`mcp/store.ts`); todo valor de variável e
  cabeçalho é secreto por padrão, no cofre como `mcp:<id>:env:<NOME>` /
  `mcp:<id>:header:<Nome>`. Secreto vazio ao salvar = manter o guardado. Remover o MCP
  apaga os segredos dele (`removeSecretsWithPrefix`). `secrets.ts` grava em fila.
- Liberação por projeto em `project-settings` (`mcp:<id>`); MCP novo liberado em todos.
- "Testar" (`mcp/test.ts`) usa `@modelcontextprotocol/sdk` (stdio, Streamable HTTP,
  SSE). Roda na pasta do usuário: na pasta do app (que tem package.json) o npx travou
  por minutos. Limite de 90 s para local (só o npx leva 25–35 s para conferir o pacote)
  e 30 s para remoto. Erros viram instrução e passam por `redact` (tira segredos).
- **Erro de MCP numa conversa** passa pelo mesmo filtro (`mcp/redact.ts`), nas duas IAs: aviso de MCP que
  não iniciou, erro da resposta, falha ao enviar e ao abrir. Sai o valor como veio, escapado e sem o
  "Bearer" da frente. Porquê: o Codex repete o erro do servidor, que pode repetir a chave.
- **Windows / npx**: o Claude Code, o Codex e o cliente oficial (cross-spawn) iniciam
  `npx`, `uvx` etc. sozinhos (conferido), então o comando vai como cadastrado, sem
  `cmd /c`.
- **Claude**: `mcpServers` + `strictMcpConfig: true` (isso já tira plugins, `~/.claude`
  e conectores claude.ai; conferido) + `ENABLE_CLAUDEAI_MCP_SERVERS=false` +
  `MCP_TIMEOUT=90000`. "Liberar sem perguntar" = `mcp__<nome>` em `allowedTools`;
  senão passa pelo `canUseTool` (e o bypass vale).
- **Chave de MCP nunca vai na linha de comando** (v1.7, regra S11): `env` e `headers`
  levam as chaves do dono, e a linha de comando outros programas do computador podem ler.
  No Claude, `mcpServersDelivery: 'initialize'` manda tudo pela entrada do processo
  (conversas, automações e resumo). Exige Claude Code 2.1.261 ou mais novo; o que vem com o
  app já é mais novo e a atualização só sobe. Com um antigo, o SDK encerra a sessão com
  erro: nunca volta sozinho à linha de comando. O Codex já recebe pela entrada (JSON-RPC).
- **Codex**: o `config` do `thread/start` **se soma** ao `~/.codex` (sobrescrever
  `mcp_servers` inteiro não apaga nada; conferido). Então: `features.apps=false`,
  `features.plugins=false` e cada MCP do computador (lido por `config/read` com o cwd)
  ganha `enabled=false`. O login continua em `~/.codex`. Aprovação: `prompt` (pedir) ou
  `approve` (liberar); valores aceitos: auto, prompt, writes, approve. O pedido chega
  como `mcpServer/elicitation/request` com `_meta.codex_approval_kind =
  mcp_tool_call`; responder `{action: accept|decline, content: {} | null}`. O Codex só
  vê um MCP que já terminou de iniciar: `codex.ts` espera os locais (até 90 s, com
  `startup_timeout_sec=90`) antes da primeira mensagem. SSE não é aceito: fica de fora,
  com aviso.
- Na conversa, a ferramenta aparece com o nome do MCP (`mcpToolLabel`).

### Navegador (S18, v1.8)

- **Um navegador só, de dois jeitos** (decisão do dono; muda a da v1.3, que tinha dois). **Sem as
  contas** é o padrão: um Chrome à parte, com pasta temporária (`browser-temp`) e um contexto por
  conversa, apagado quando a última aba fecha. **Com as contas** (`web_open` com `com_contas: true`):
  o perfil `<dados>/browser-profile`, onde o dono entrou nas contas dele.
- **A senha nunca passa pela IA nem pelo app.** Quem entra é o dono. A janela "Abrir para entrar nas
  contas" é o **Chrome comum, sem controle nenhum**: com controle ligado (como era até a 0.1.7) o
  Chrome diz ao site que é automatizado (`navigator.webdriver`) e o Google recusa o login. O app só
  sabe se a janela está aberta pelo `lockfile` do perfil; com ela aberta, ninguém usa as contas.
- **Sem porta de controle**: os Chromes dos agentes são controlados por canal interno do processo
  (`--remote-debugging-pipe`). Uma porta entregaria as contas a qualquer programa do computador. Não
  escondemos do site que o Chrome dos agentes é automatizado: não é para driblar ninguém.
- **Quem pode usar as contas** (`tools/web-access.ts`): cartão que o bypass não aprova, por endereço
  exato (`ads.google.com` não vale para `google.com`) e por conversa, um para ler e outro para mexer
  (clicar, escrever, escolher). O CEO não pede para ler e pede para mexer. Fica só na memória: acaba
  quando a conversa ou o app fecha, ou quando o dono retira o site em Configurações da conversa, em
  "Sites com a sua conta" (vale já para o próximo clique). Automação: só os sites que o dono marcou nela,
  no painel do gatilho, cada um com o seu nível, **"Só ler" (o padrão) ou "Ler e mexer"**. Quem marcou antes
  de haver nível fica em "Só ler". A recusa também vira uma linha no histórico (`webSites`, gravado por `automations:setWebSites`; `engine.save` e as ferramentas não mexem).
- **O sim do dono vale para o conteúdo que ele viu** (`automations/seal.ts`, a "impressão digital"):
  passos, prompts, códigos, o **texto** das skills usadas (seguem no disco, fora da automação) e a
  conta de cada conector. Mudou qualquer um, por quem for, inclusive o CEO ou o próprio dono, os
  sites ficam **suspensos** e a automação navega sem as contas até "Li e confirmo", na tela, com o que
  mudou à vista. O sim leva a impressão do que foi lido: se mudou de novo, não vale. Pôr outro site
  não confirma o resto. Nenhuma ferramenta de agente confirma. A mesma impressão serve ao webhook (S15).
- O que se confere é **o que está rodando** (`engine.sitesFor`): a automação gravada, os passos copiados
  para a execução e o texto da skill que o agente recebeu. Uma execução antiga, ou com passos que já
  foram desfeitos, não usa as contas. Orientação escrita por agente que o dono não leu num cartão (a do
  CEO vai direto) também tira as contas daquela execução, e o mesmo vale para o card que a disparou, se o
  título ou a descrição de agora não forem do dono (`foreignCard`; card antigo, sem autor guardado, não
  se sabe, então não vale). Automação marcada antes disto começa suspensa.
- **O que não foi aprovado não carrega**: `Fetch.enable` no Chrome inteiro, em documentos. Pega
  clique, redirecionamento, pop-up e quadro interno antes de o pedido sair. Um quadro interno (iframe)
  de endereço não aprovado também não abre, e a resposta diz qual. No `web_open`, um redirecionamento
  pede o cartão do endereço novo e segue. **Service worker furava isso** (a página abre da cópia
  guardada, sem rede): a pasta `Default/Service Worker` é apagada a cada abertura e as abas o ignoram.
- **Tela de login** (endereço típico, ou formulário com uma senha e um usuário): com as contas nem
  carrega, e a resposta é `precisa_login` só com o nome do site, mais aviso do Windows (1 por minuto).
  Em nenhum dos dois jeitos o agente clica, escreve, rola ou tira print nela: `watch()` em `web.ts`,
  um ponto só para todas as ferramentas.
- **Trava de rede** (`tools/net-guard.ts`): todo pedido dos Chromes dos agentes sai por um
  intermediário do app, que resolve o nome, recusa endereço deste computador ou da rede interna e
  conecta naquele mesmo IP (conferir antes e deixar o Chrome resolver de novo abriria a troca de IP).
  WebRTC e QUIC ficam fechados. Exceção: `localhost` na porta que o dono liberou no projeto (aba
  Configurações, em Ferramentas, `localPorts`; as portas do próprio app, nunca), só sem as contas. `file://`, nunca.
- A porta liberada de `localhost` só abre **numa aba aberta naquele site** (`atHome` em `web.ts`): uma
  página pública do mesmo agente fica noutra sala e não alcança o site em teste.
- Se o elemento **mudou de nome, tipo ou endereço com o cartão aberto**, o sim não vale.
- **Bloqueios**: downloads e todas as permissões (`grantPermissions([])` = negue tudo). Se um não
  ligar, o navegador não abre. Antes a lista era por nome, e três nomes tinham mudado no Chrome sem
  ninguém notar (câmera, microfone e área de transferência).
- **O dono fica sabendo na conversa** (`tell` em `web-access.ts`, uma linha igual por minuto no máximo):
  falta entrar na conta, outro agente está com a vez, endereço da rede interna recusado.
- **Um agente por vez nas contas**; parado por 10 minutos, as abas fecham e ele perde a vez.
- **Ligar e bloquear**: no app, o conector `web` tem dois interruptores (`webPublic`, `webAccounts`);
  no projeto, as chaves `web-public` (sem as contas) e `web` (com). Quem vem da 0.1.7 não ganha nada
  ligado: `browser` antigo vira o sem contas, do jeito que estava, no app e em cada projeto.
- **Retrato** = texto visível (até 8 mil caracteres) + até 150 clicáveis/campos com `ref`. Até 3 abas
  por conversa. "Sites permitidos" (`web-browser.json`) é o teto para o uso **das contas**; sem as contas ele não vale (DV16).
- **S29, site público pede 1 vez por site** (decisão do dono em 30/12): sem as contas, agente sem bypass pede cartão na
  primeira vez em cada endereço exato, com o endereço inteiro. O sim vale naquela conversa (não só na sessão), fica na
  memória e acaba com "Parar todos" e ao fechar o app. Redirecionar ou clicar para outro site pede de novo, antes de o
  pedido sair (`filterPublic` em `web.ts`, `publicGateOf` em `web-access.ts`); janela nova não carrega e o agente recebe o
  endereço; formulário enviado a outro site não é reenviado pelo app. Quadros internos são parte da página e passam. Bypass e
  CEO, conferidos na hora, não pedem. Passo de automação não pede: ninguém está olhando. `localhost` e rede interna: só a trava de rede decide.
- **Contas abertas**: nomes de sites com cookie seguro, httpOnly e de mais de um dia; no Google, só os
  cookies da sessão. A tela nunca vê cookie nem valor. "Sair de todas as contas" apaga o perfil.
- O Chrome às vezes leva uns 10 segundos para fechar (até com a configuração de fábrica): o app espera
  15 antes de encerrar, para não perder os cookies.

## Chamadas de fora: webhook (S15, v1.8)

Um endereço da internet que roda **uma** automação. Código em `src/main/webhook/`, tipos e limites em
`shared/webhook.ts`, dados em `webhooks.json`. É a única porta do app para fora, e quem chama não é o dono.

- **Só o dono liga**, por automação, no Gatilho, depois de rolar o conteúdo até o fim (passos, códigos, prompts,
  texto das skills, conectores, destinatários, sites). O sim vale para a impressão digital desse conteúdo, a mesma
  dos sites (`automations/seal.ts`). Mudou, por quem for, inclusive o dono: **pausa** e avisa; voltar ao texto antigo
  não religa. É conferido de novo ao começar, antes de cada agente e de cada e-mail. Ao seguir depois de uma aprovação
  confere-se também que a chamada continua ligada e não pausada (E5): desligar segura quem já esperava.
- **Automação com horário "Desligada" não recebe chamada**: o mesmo 404. Sem horário a chave não existe na tela, e não conta.
- **Agente nenhum fica sabendo**, nem o CEO: ferramentas, relatos e listas não mostram o webhook nem as execuções de
  fora (`engine.list` só as mostra à tela).
- **Chave** de 32 bytes, mostrada uma vez; o app guarda só o resumo (sha256). Vai no cabeçalho `Authorization`, nunca
  no endereço, que fica em históricos. Trocar mata a anterior; desligar e ligar cria endereço e chave novos.
- **Receptor** (`receiver.ts`): servidor e porta próprios, em 127.0.0.1, e o arquivo só importa módulos do Node. Uma
  rota, só POST. "recebido" ou o mesmo 404 para todo o resto (chave errada, desligado, pausado, acima do limite,
  outro Host). A chave e o limite são conferidos antes de ler o corpo.
- **Limites**: 10 por hora e 50 por dia por automação, uma rodando e uma esperando; texto de até 20.000 caracteres;
  o excesso é recusado e contado. As execuções de fora têm teto próprio e não empurram as outras do histórico. "Parar
  todos" cancela a que roda e a que espera; a chamada continua ligada.
- **O texto é dado**: entra citado (`guidance.ts`, origem `outside`), nunca em código. E-mail só vai a endereço
  **escrito no passo**, comparado inteiro: `dono@empresa.com` não é `dono@empresa.com.br` (E7).
- **Roda limitado e sem bypass** (`agents/limited.ts`): só Claude, só Read, Glob, Grep, Write e Edit, dentro da pasta do
  projeto pelo caminho real. Sem comandos, internet, MCP, ferramentas do app nem configurações do Claude Code da
  pasta.
  Passo com ChatGPT (ele lê o disco todo por comandos) ou "Mover card" impede ligar. Não há opção de afrouxar.
  - **Só escreve em `recebidos/`** do projeto, que o app cria (E3). Uma skill, um guia ou um programa do projeto trocado por
    ele viraria ordem para um agente com mais poder. Nem ali escreve CLAUDE.md, AGENTS.md ou nome com ponto na frente.
  - **Não lê `.env`, `.git` nem arquivos de chave** (`SECRETS`): a resposta pode sair por e-mail. Nas buscas quem os pula é
    o próprio Claude Code, pelas regras `UNREADABLE`; `tests/limitado.test.ts` confere isso no programa de verdade. A lista
    é por nome: senha dentro de um arquivo comum ele lê.
- **Túnel** (`tunnel.ts`): o app não configura a Cloudflare. O dono diz, em Conectores, o endereço e o arquivo
  `<número>.json`; o app guarda o caminho e **nunca o abre**. Escreve `<dados>/tunnel/config.yml` com um destino só, o
  receptor, **a cada abertura do programa**, também na volta de uma queda (E2); sem conseguir escrever, não abre. Sobe o
  `cloudflared` apenas com automação ligada. A configuração é local de propósito: no site da
  Cloudflare, outra pessoa poderia mudar o destino. O menu lateral avisa enquanto recebe. O app caiu? O programa que
  sobrou é encerrado na abertura seguinte, conferindo o processo (`closeLeftover`).
- Limites honestos: a Cloudflare consegue ler o texto que passa; os arquivos do projeto que o agente lê não fazem
  parte da impressão digital; o agente pode ser enganado pelo texto e escrever algo errado em `recebidos/`.

## Atualização automática

- Decisões do dono: repositório **público** (por enquanto), atualização **perguntando**
  antes de reiniciar, instalador **sem assinatura** (por enquanto).
- **Push na `main` não publica.** Cada versão sai uma vez só, com tudo junto, quando o dono decide:
  o agente DevOps roda `npm run release` no computador (versão, build, instalador e Release). A
  Action `release.yml` faz o mesmo, mas só quando alguém a manda rodar ("Run workflow").
- A versão é sempre a da última Release mais um (`0.1.N`, em `scripts/release.mjs`), venha de onde
  vier. A Release sai como `release`: rascunhos seriam ignorados pelo atualizador.
- No app: `electron-updater` só no app instalado; confere ao abrir e a cada 1 h,
  baixa em segundo plano, avisa (faixa no topo + aviso do Windows) e instala com
  "Reiniciar agora" ou ao fechar. O menu do ícone mostra a versão e "Procurar
  atualizações" / "Reiniciar e atualizar".
- **Cópia dos dados antes de instalar** (v1.8, `src/main/backup.ts`): em "Reiniciar agora" e ao
  fechar com versão baixada, a pasta de dados vai para `<dados>\copias`, as 2 últimas. **Sem a
  cópia, a versão nova não entra**: o app reabre na atual e a faixa diz por quê, com quanto falta de
  espaço (ao fechar, um aviso do Windows, e a faixa na próxima abertura). Nela, **só o dono** pode
  "Atualizar sem cópia" (decisão do CEO, 29/12): o risco escrito, um segundo clique, e vale só aquela
  vez. Fechar o app nunca instala sem cópia. "Ver as cópias dos dados", no menu do ícone, abre uma
  janela que diz o que entra e que **o que ele apagou continua nas 2 últimas cópias**.
- Roda **depois** de parar tudo e gravar: o Windows recusa trocar um arquivo que está sendo
  copiado, e uma conversa gravada naquele instante se perderia (medido).
- Entra tudo, menos o que está na lista `LEFT_OUT`: as contas do navegador, os caches, os
  programas baixados e `quick-chats` (a pasta de trabalho dos agentes, que o app não muda ao
  atualizar). `Local State` precisa ir: é a chave, protegida pelo Windows, que abre `secrets.json`.
- A cópia nunca sai do computador. O que o dono apagar continua nela até sair das 2 últimas.
- A faixa diz o que acontece ao reiniciar (v1.7): sem agente trabalhando, tudo continua;
  com um ou mais, quantos vão parar. A conta (`agents/working.ts`) inclui agente
  iniciando, esperando você e em passo de automação.
- Escolhido em vez de "`git pull` + build local" (o app instalado não tem código nem
  Node) e de um listener permanente (o GitHub não avisa o PC sem um servidor no meio).

## Bandeja, início e instalador

- Fechar no X **esconde** a janela; o app continua na bandeja para as automações.
  "Sair do The Tree" no menu do ícone encerra de verdade. Na primeira vez que fecha,
  um aviso explica isso.
- O app instalado liga "iniciar com o Windows" na primeira abertura (com `--hidden`,
  começa só na bandeja); dá para desligar no menu do ícone. O modo dev não mexe nisso
  (`app.isPackaged`), e a marca é `startupConfigured` em `app-state.json`.
- Instalador NSIS (`npm run dist` → `dist/The Tree Setup <versão>.exe`): atalhos na
  área de trabalho e no menu Iniciar, pasta escolhível, sem assinatura (o Windows
  mostra o aviso do SmartScreen). Fixar na barra de tarefas não é possível pelo
  instalador; o usuário faz manualmente.
- **`asar: false`** e **`npmRebuild: false`**: os agentes executam binários de dentro
  de `node_modules` (Codex resolve o .exe pelo pacote), o que não funciona dentro de
  asar. O instalador carrega os dois agentes (Claude Code e Codex).
- `appId`/`AppUserModelId`: `com.thetree.app` (necessário para os avisos do Windows).
