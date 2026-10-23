# Orquestra: especificação de design

Documento de apoio ao protótipo `orquestra-design.html`. O protótipo é a **referência visual e comportamental**; este documento explica as decisões, os modelos de dados e as regras. Não é código de produção: reimplemente na stack real do app.

Marcadores usados:

- **[SPEC]** comportamento esperado no app real
- **[PROTÓTIPO]** simplificação feita só para demonstrar
- **[ISSUE]** problema conhecido, a resolver no desenvolvimento
- **[ABERTO]** decisão de produto ainda não tomada

---

## 1. Visão geral

App desktop **gratuito e customizável** para orquestrar agentes de IA, alternativa ao Maestri. Um workspace reúne componentes:

- Nativos: Terminal, Notas, Anexos, Portal (navegador), Explorador de arquivos.
- Widgets HTML customizáveis, criados e compartilhados pelos usuários (ex.: Jira/Trello, Git, Uso das IAs).

Dois modos de layout, que coexistem em cada workspace:

1. **Canvas infinito:** cartões livres, pan, zoom, minimapa e conexões.
2. **Quadrantes:** grid em árvore de divisões (estilo tmux, i3, FancyZones), sem sobreposição.

---

## 2. Estilo visual

**Direção:** terminal retrô com toques de Cyberpunk 2077 e Matrix, **sem exagero**.

- Fundo escuro, fonte monoespaçada, bordas finas de 1px, cantos pequenos.
- Cartões flat, sem sombras pesadas. Brilho apenas em seleção e atividade.
- Linhas de varredura (scanlines) quase invisíveis e opcionais.
- Texto corrido (notas, widgets) usa uma sans-serif para legibilidade.

### Tipografia

| Uso | Fonte | Observação |
|---|---|---|
| Interface | JetBrains Mono | 13px, altura de linha 1.5 |
| Texto corrido | IBM Plex Sans | Notas, tickets, páginas |

### Tema (definido pelo usuário)

Um tema é `{ nome, acc, ac2, bg }` mais o raio de canto e a intensidade das scanlines.

| Variável | Função | Padrão |
|---|---|---|
| `accent` | Ação, seleção, atividade | `#e6d94c` |
| `accent2` | Apoio: status, ícones, destino de vínculo | `#4fd1c5` |
| `bg` | Fundo | `#090c10` |
| `hot` | Erro (fixa) | `#ff4d6d` |
| `r` | Raio dos cantos | 3px (faixa 0 a 12) |
| `scan` | Opacidade das scanlines | 0.06 (faixa 0 a 0.4) |

Derivadas por `color-mix`:

| Variável | Fórmula |
|---|---|
| `surface` | `bg` 92% + branco 8% |
| `raised` | `bg` 85% + branco 15% |
| `line` | `accent` 20% sobre `bg` |
| `line-strong` | `accent` 55% sobre `bg` |
| `text` | branco 86% + `accent2` 14% |
| `muted` | `text` 50% + `bg` |
| `dot` | `accent2` 16% + `bg` (grade do canvas) |

Presets: **Sinal** (`#e6d94c` / `#4fd1c5` / `#090c10`), **Matrix** (`#3ddc84` / `#8affc1` / `#060b08`), **Neon chuva** (`#ff3e9d` / `#38e1ff` / `#0b0914`), **Âmbar CRT** (`#ffb000` / `#ff7a2f` / `#0d0905`).

---

## 3. Estrutura da tela

- **Topbar (38px):** botão da sidebar, logo, breadcrumb do workspace, contador de agentes ativos, alternador de modo (canvas | quadrantes), seletor de layout e botões "+ coluna" e "+ linha" (só no modo quadrantes), busca (`ctrl/cmd + K`), simular atividade, editor de tema.
- **Sidebar (208px, recolhível):** lista de workspaces e botão de configurações.
- **Área central:** canvas ou grid, conforme o modo.
- **Flutuantes:**
  - Barra de componentes: topo central.
  - Menu contextual do selecionado: logo abaixo da barra (canvas) ou na parte inferior (quadrantes).
  - Minimapa e zoom: canto inferior direito (só canvas).
  - Paleta de comandos e modal de configurações: sobrepostos.

---

## 4. Componentes

### Anatomia do cartão

- **Cabeçalho (28px):** `[ícone] [nome] – [● estado]`. O estado é opcional; o ponto muda de cor (ok, atenção, erro, neutro). Serve de alça de arraste.
- **Corpo:** conteúdo do componente.
- **Rodapé (opcional):** informação contextual. O **Terminal** mostra o diretório de trabalho (`⌂ ~/projetos/api`) e o agente em uso. Widgets mostram a origem ("por @ana") e se usam o tema.

### Estado do cabeçalho

**[SPEC]** O estado do Terminal deriva do processo: saída recente = rodando; silêncio = aguardando; código de saída = concluído ou erro. Widgets informam o próprio estado ao host.

### Componentes do protótipo

| Componente | Tamanho padrão (canvas) | Estado de exemplo |
|---|---|---|
| Terminal | 420 × 250 | rodando |
| Notas | 290 × 210 | salvo |
| Anexos | 260 × 170 | 3 arquivos |
| Portal | 360 × 215 | carregado |
| Explorador | 240 × 215 | `~/api` |
| Jira (widget) | 300 × 260 | 3 tickets |
| Git (widget) | 330 × 260 | 2 alterados |
| Shell | 420 × 200 | zsh |
| Uso das IAs (widget) | 260 × 300 | 3 provedores |
| Pomodoro (widget, cores próprias) | 230 × 170 | livre |

**[PROTÓTIPO]** Todo conteúdo é estático e ilustrativo.

---

## 5. Widgets customizáveis

**[SPEC]** Contrato proposto:

- Cada widget roda em **iframe com `sandbox`**.
- **Tema:** o host injeta as variáveis CSS acima. Quem as usa acompanha o tema; quem não usa mantém as próprias cores (liberdade total).
- **Dados e eventos:** por `postMessage`.
- **Manifesto:** nome, ícone, tamanho padrão e as **conexões/permissões** que o widget precisa.
- **Segredos:** o widget nunca recebe chaves de API. O host faz as chamadas externas por proxy (o widget pede "liste meus tickets", o host executa).
- **Compartilhamento:** arquivo HTML único com manifesto. **[ABERTO]** formato final e galeria da comunidade.

---

## 6. Modo canvas

- **Pan:** arrastar o fundo, ou rolagem simples.
- **Zoom:** `ctrl/cmd` + rolagem, em direção ao cursor. Faixa de 25% a 200%. Botões `−`, `+`, `100%` e "ajustar" (enquadra todo o conteúdo).
- **Grade de pontos:** acompanha pan e zoom.
- **Mover cartão:** arrastar pelo cabeçalho (o delta é dividido pelo zoom).
- **Seleção:** borda na cor principal com brilho leve.
- **Menu contextual:** ações por tipo (Terminal: Agente, Diretório, Limpar, Reiniciar; Git: Branch, Diff, Commit; etc.). Duplicar e Fechar são comuns a todos.

### Conexões

- Linha curva (Bézier) entre as bordas voltadas uma para a outra, com um ponto em cada ponta.
- **Repouso:** cinza discreto. **Atividade:** cor principal, tracejado animado (7/9, 0,7s), leve brilho.
- Nunca deve distrair, mas deve ser bem visível quando acende.
- **[PROTÓTIPO]** atividade simulada por timer (ciclo de 2,4s). **[SPEC]** acender com eventos reais (um componente escrevendo em outro).

### Minimapa (180 × 112)

- Mostra cartões, as linhas de conexão (acendem junto) e o retângulo da área visível.
- Clicar ou arrastar move a visão. A escala fica travada durante o arrasto.

---

## 7. Modo quadrantes

### Modelo de dados (árvore de divisões)

```json
{
  "root": {
    "t": "h",
    "ch": [
      { "t": "v", "ch": [ { "k": "terminal", "n": "Agente 1" }, { "k": "shell" } ], "w": [1, 0.5] },
      { "k": "uso" }
    ],
    "w": [1, 0.4]
  },
  "links": [ { "a": "<id da célula>", "b": "<id da célula>" } ]
}
```

- **Folha (célula):** `{ k: tipo do componente | null, n: nome opcional }`. Em produção, dar um `id` estável a cada célula.
- **Divisão:** `{ t: "h" | "v", ch: filhos, w: pesos }`. `h` = filhos lado a lado; `v` = empilhados.
- Cada divisão tem **pesos próprios**: cada coluna pode ter alturas diferentes, e cada linha larguras diferentes.

**Normalização após qualquer mudança:**

1. Divisão com um único filho vira o próprio filho.
2. Divisão filha com a mesma direção do pai é achatada no pai (pesos proporcionais).

### Regras de interação

| Ação | Comportamento |
|---|---|
| Redimensionar | Alça no vão de 8px entre irmãos. Afeta só os dois vizinhos. Peso mínimo de 8%. |
| Mover | Arrastar o **cabeçalho**. Centro (30% a 70%) **troca** os conteúdos. Borda **encaixa** do lado do alvo. |
| Mover para borda externa | Faixa de 22px. Cria coluna ou linha de largura/altura total, inclusive no começo. |
| Prévia | Faixa colorida mostra o destino antes de soltar. |
| Remover | Apaga a célula; os vizinhos ocupam o espaço. Mover uma célula não deixa buracos. |
| Nova célula vazia | Setas ← ↑ ↓ → na barra inferior (relativas à selecionada); "+ coluna" e "+ linha" na topbar (borda externa direita e inferior). |
| Barra de componentes | Com célula selecionada, troca o conteúdo dela. Sem seleção, preenche a primeira célula vazia. |
| Esvaziar | Mantém a célula, remove o componente. |

**Limitação aceita:** a árvore não representa layouts em "cata-vento".

### Presets de layout

Seu exemplo (4 agentes em 2×2 com colunas independentes, shell abaixo, coluna de uso à direita), 2×2, 3 colunas, Principal + lateral, Célula única.

### Vínculos "Enviar para…"

- Criar: selecionar a célula → **Enviar para…** (barra inferior) → clicar no destino. Uma linha acompanha o mouse; `esc` cancela.
- Remover: ✕ na barra inferior. Vínculos de células removidas somem sozinhos.
- **Visual (mesma linguagem do canvas):** curva cinza em repouso; acende e anima quando há dados fluindo. A origem ganha borda na cor principal; o destino, na cor de apoio.
- **Etiquetas no cabeçalho:** origem mostra `→ destino`; destino mostra `← origem`. O tooltip diz o que é enviado, conforme o tipo (saída, ticket, diff, texto, limites...).
- **[ISSUE]** Ao mover uma célula, a linha do vínculo não acompanha durante o arrasto. Resolver recalculando a geometria a cada quadro a partir do layout atual; vínculos devem referenciar **ids de célula**, nunca posições.
- **[ABERTO]** O que cada componente faz ao receber dados (a Nota anexa ao fim? substitui? mostra só a última execução?).
- **[ABERTO]** Regra de interação no modo quadrantes. Recomendação: **leitura implícita** (um componente pode observar os outros) e **escrita explícita** (só via vínculo), para evitar efeitos imprevisíveis e vazamento de dados entre widgets.

---

## 8. Workspaces (sidebar)

- Cada workspace guarda: nome, contagem de agentes ativos, layout de canvas, árvore de quadrantes, modo atual e vínculos.
- `+` cria um workspace vazio. Duplo clique no nome renomeia. Trocar recarrega o canvas inteiro (zoom volta a 100%).
- Cada item mostra a quantidade de componentes e de agentes ativos.
- Rodapé: botão de configurações e "layout salvo automaticamente".
- **[PROTÓTIPO]** tudo em memória. **[SPEC]** persistência em arquivos do workspace.
- **Ideia:** destacar na sidebar quando um agente de outro workspace termina ou pede ajuda (o ponto muda de cor).

---

## 9. Paleta de comandos (`ctrl/cmd + K`)

- Busca sem acentos e sem diferenciar maiúsculas, por substring, com subsequência como alternativa.
- Grupos: seleção (duplicar, fechar), componentes (adicionar), no canvas (focar), workspaces (ir para), ações (novo workspace, ajustar zoom, alternar canvas/quadrantes, alternar sidebar, editor de tema, atividade simulada), temas, configurações.
- Lista recalculada a cada abertura. Setas navegam, `enter` executa, `esc` fecha.
- **Ideia futura:** buscar e instalar widgets da galeria da comunidade.

---

## 10. Configurações (modal, 3 abas)

### Temas
Presets e temas do usuário (aplicar, excluir), "salvar o tema atual", importar e exportar JSON (validar cores hexadecimais).

### Templates de workspace
Um template guarda o canvas (`[tipo, x, y]`), a árvore de quadrantes e o modo preferido. Vêm prontos: Dev + Git + Jira, Revisão de código, 4 agentes + shell + uso, Pesquisa e notas, Canvas vazio. "Salvar workspace atual" cria um template do usuário.
**[ISSUE]** vínculos "enviar para" ainda não são salvos nos templates.

### Conexões
Jira, Trello, GitHub e Webhook genérico. Cada uma permite login (OAuth) e/ou chave de API; campos sensíveis mascarados; status conectado/desconectado e quais widgets usam a conexão.

**[SPEC] Segurança:**

- Segredos no cofre do sistema (Keychain, Credential Manager, libsecret), **nunca** nos arquivos de workspace ou template, para que compartilhar não vaze credenciais.
- Cada widget só usa as conexões que declarar no manifesto **e** que o usuário permitir.
- **Ideia:** um widget sem conexão mostra "desconectado" no cabeçalho, com atalho para a aba Conexões.

**[PROTÓTIPO]** a aba não envia nem salva nada.

---

## 11. Acessibilidade e movimento

- Respeitar `prefers-reduced-motion` (cursor piscando e linhas animadas desligam).
- Botões icônicos têm `aria-label`/`title`; foco visível na cor principal.
- **A fazer:** navegação completa por teclado no grid e no canvas (mover/redimensionar sem mouse) e contraste mínimo validado para temas personalizados.

---

## 12. Sugestão de ordem de implementação

1. Sistema de tema (tokens, derivações, editor) e componente base de cartão.
2. Terminal real, com cabeçalho de estado e rodapé de diretório.
3. Workspaces e persistência.
4. Modo quadrantes (árvore, redimensionar, arrastar, remover). É mais simples que o canvas e entrega valor cedo.
5. Canvas (pan, zoom, minimapa).
6. Conexões e vínculos, com eventos reais.
7. Paleta de comandos.
8. Sistema de widgets (sandbox, manifesto, proxy de conexões) e aba de conexões.
9. Templates e compartilhamento.

---

## 13. Decisões em aberto (resumo)

- O que cada componente faz ao receber dados de um vínculo.
- Regra de interação no modo quadrantes (recomendação na seção 7).
- Formato final do manifesto de widgets e da galeria da comunidade.
- Persistência real e sincronização.
- Salvar vínculos nos templates.
- Mover vínculos junto com a célula durante o arrasto.
