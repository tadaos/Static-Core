# T5 — Codex: instruções de role

Status: passou com ressalva de resume. Role soma com AGENTS.md em sessão nova; trocar role no resume não aplicou o novo marcador nesta versão.

## Teste offline reproduzível (sem tokens)
`node spike/codex/probe.cjs prompt`

Launcher cria CODEX_HOME isolado no workspace, remove CODEX_THREAD_ID/SESSION_ID/TOOL_CALL_ID herdados e executa `codex debug prompt-input -c developer_instructions="ROLE_MARKER_T5_9237" "Return OK only."` no diretório fixture que contém AGENTS.md com `REPO_MARKER_T5_4812`.

## Resultado
Exit 0. JSON de prompt contém simultaneamente:
- mensagem role=developer, texto ROLE_MARKER_T5_9237;
- mensagem com `# AGENTS.md instructions for .../role-fixture` e REPO_MARKER_T5_4812.

Conclusão limitada: developer_instructions não substituiu AGENTS.md nesta composição offline do 0.163.0. Não prova obediência do modelo nem semântica de resume. Não alterei AGENTS.md do repo nem cwd para atribuir uma role real; cwd fixture isola o teste.

Evidência bruta local: spike/codex/evidence/prompt.stdout.txt e .stderr.txt (ignorados: contêm instruções herdadas do ambiente). Código e marcadores permitem reprodução sem publicar esse contexto.

## Pendências
Sessão TUI descartável com start/resume, comparação de hashes/duplicação, mantendo cwd constante.

## Teste real concluído (harness externo autenticado)
CLI 0.163.0, modelo configurado GPT-6.1-Sol, `-s read-only`, `--no-daemon`, `--no-alt-screen`. Mesmo cwd em todas as etapas: `%LOCALAPPDATA%/stcore-spike/work/codex-roles`. Fixture AGENTS.md criada via método writeFile do harness (não na raiz do repo). Confiança dessa pasta descartável definida por override da invocação, autorizado pelo Claude, sem persistir confiança no projeto.

| Etapa | Config developer_instructions | Resposta (prompt só pede os marcadores) |
|---|---|---|
| Nova sessão, harness id=2 | ROLE_START_T5_9237 | REPO_MARKER_T5_4812 ROLE_START_T5_9237 |
| Após kill, `codex resume 01a15b98-aa40-7670-a8df-c2e4dbdd8107`, harness id=3, mesmo cwd | ROLE_RESUME_T5_7193 | REPO_MARKER_T5_4812 ROLE_START_T5_9237 |
| Controle: OUTRA sessão nova, harness id=12, mesmo cwd | ROLE_RESUME_T5_7193 | REPO_MARKER_T5_4812 ROLE_RESUME_T5_7193 |

Screens: `spike/codex/evidence/role-{start,resume,control}-result.json`; metadados de spawn em external-role-*.json. Não usei resume --last nem UUID principal.

### Evidência independente limitada
`role-audit.ps1` leu somente o rollout com esse UUID descartável, após encerrar a sessão (estava bloqueado por writer quando viva). Exportou somente tipos/roles/números de linha e marcadores em `evidence/role-rollout-markers.json`, sem copiar a conversa ou config inteira. Linha 3: response_item/message/developer contém ROLE_START_T5_9237. Linha 6: response_item/message/user contém REPO_MARKER_T5_4812. Nas linhas exportadas após resume, resposta ainda contém START; marcador RESUME não apareceu no rollout inspecionado.

Não tratar rollout como API estável nem afirmar que essa inspeção representa todo o prompt enviado à API. O resultado comportamental e o controle em sessão nova sustentam a regra conservadora: **congelar role por sessão; mudar role requer sessão nova também no Codex 0.163.0**, até provar alternativa oficialmente suportada. O teste não cobriu compactação, fork ou todas as formas de resume.

## Conclusão
- developer_instructions soma com AGENTS.md em nova sessão (offline e resposta real).
- Resume não é mecanismo comprovado para aplicar mudança de role; a amostra conservou a antiga.
- Cwd preservado em start/resume/controle; nenhum AGENTS.md/CLAUDE.md do projeto real foi reescrito.
- Todas as TUIs descartáveis do teste foram encerradas via harness kill. O observador de hooks não foi usado nestas sessões.
