1. **Prévia:** criar sessão efêmera registrada pelo main, com identidade distinta de card; nunca aceitar UUID inventado como substituto do nó salvo.
   - `owned()`, `current()`, proofs, eventos e cleanup hoje dependem do card persistido; precisam resolver explicitamente `card | preview`.
   - Preservar embedder/frame, nonce, token único, generation e cancelamento; fechar ao sair do estúdio ou workspace.
   - Começaria com prévia ao salvar. Rascunho em memória exige snapshot coerente de todos os arquivos e manifesto, com geração própria.
   - Concessões iguais permitem efeitos reais: prévia pode escrever storage e executar HTTP. Não reutilizaria secrets automaticamente; habilitação explícita para a sessão.

2. **Secrets:** `inject` basta para Bearer/token simples, mas falta contrato de seleção, escopo e revogação.
   - Exigir origens contidas em `requests.http`, concessão de rede **e autorização específica para usar cada chave**.
   - Header em allowlist curta (`Authorization`, `X-API-Key`); rejeitar controles, colisões entre secrets e sobrescrita pelo iframe.
   - Proibir redirects autenticados entre origens, mesmo quando ambas são concedidas; revalidar autorização em cada hop.
   - HTTP autenticado genérico pode devolver o segredo refletido pelo servidor. Aviso não sustenta “nunca chega ao iframe”; essa promessa precisa mudar ou manter receitas com resposta filtrada.
   - Vincular autorização ao hash; troca de chave cancela chamadas pendentes. Sem plaintext fallback, logs ou mensagens de erro com credenciais.

3. **Editor:** prefiro CodeMirror carregado ao abrir o estúdio; medir bundle/build antes de assumir os ~300 KB.
   - Editor no renderer confiável; código do usuário executado exclusivamente no iframe isolado, sem relaxar CSP para inline/eval.

4. **Importação:** JSON serve para v1; ZIP adicionaria superfície de extração sem necessidade.
   - Limitar arquivo bruto antes de ler/parsear; limitar quantidade de arquivos, bytes decodificados e base64 estrito.
   - Rejeitar traversal, caminhos absolutos, nomes reservados Windows, colisões por caixa, `__sdk` e entradas especiais.
   - `manifest` deve ser a única autoridade: proibir `files["component.json"]`; gerar o arquivo no main.
   - Validar em staging e substituir com rollback, invalidando instâncias antes da troca; exportar snapshot consistente.

5. **Lacunas e tasks:**
   - **Erro concreto:** substituir só JS/HTML mantém `manifestHash`; hoje ele é SHA-256 apenas de `component.json`. Importação não garante revisão das permissões nem da seleção de credenciais.
   - Definir revisão obrigatória na substituição importada, mesmo com manifesto idêntico; distinguir edição local autorizada.
   - `*.json` não é servido pelo host atual; esclarecer uso. A proposta também exclui JPG/WebP/WOFF2 já suportados.
   - Os 16 MiB atuais contam bytes servidos por instância; falta quota real do pacote instalado e nas escritas.
   - Separaria T1 em contrato/settings e secrets/HTTP; T2 em arquivos/importação transacional e ciclo de vida da prévia.
   - Fixar esses contratos antes de T3/T4; incluir testes de preview→card indevido, proof obsoleto, revogação, reflexo/redirect de secrets e importação com manifesto igual.
   - Gate Electron deve verificar CSP/navegação reais; smoke visual sozinho não cobre a ponte.
