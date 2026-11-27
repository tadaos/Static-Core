# Avaliação independente da v1 de Arquivos

## 1. Bloqueadores

1. **Revisão pode congelar um salvamento incompleto.** O Excel pode gravar no mesmo arquivo entre duas leituras do snapshot e manter a identidade do caminho. O hash identifica os bytes obtidos, mesmo se misturarem duas versões. S2 precisa provar captura com escritor concorrente, troca do arquivo e saves consecutivos. Definir o critério de estabilidade e, quando ele falhar, manter o último snapshot válido e oferecer Atualizar. Se a promessa for uma revisão coerente em todos os casos, exigir uma forma de captura que impeça escrita concorrente durante a leitura ou recusar arquivos em uso que impeçam essa garantia.
2. **A garantia sobre o original depende da operação inteira no Windows.** Se um ancestral da pasta de exportação mudar depois da validação, a criação exclusiva ainda pode gravar fora do destino mostrado. Se o agente puser um hard link na pasta de trabalho, um ajuste de atributo nela pode atingir o original. Incluir no S2 o fluxo de ponta a ponta com identidade verificada nos handles, diretórios de destino firmados durante criação/publicação/limpeza e política explícita para hard links e tipos de reparse da nuvem. Provar que disco cheio ou cancelamento deixam o nome final ausente e que colisão preserva o arquivo existente. Cortar operações em raízes onde isso falhar.
3. **O isolamento tem integração e critério de corte indefinidos.** O controlador do Portal rejeita todo anexo sem ticket próprio (`src/main/portal/views.ts`). Um segundo listener independente para Arquivos deixa o anexo ser vetado. Em S1, usar autorização única por janela com tickets por tipo e testar Portal e Arquivos juntos, duas views simultâneas, acesso cruzado a revisões por workers/subframes e revogação ao fechar. Definir também o isolamento do extrator e provar que um job travado ou acima da memória é encerrado. Se falhar, retirar a operação ou o formato dependente.
4. **A abertura de propostas atravessa outra fronteira.** Um DOCX válido, sem macro, pode conter referências externas ou objetos incorporados. Abrir a proposta no Office entrega o arquivo ao aplicativo, fora do bloqueio de rede da prévia. Antes de F5, definir quais recursos são recusados na validação e em quais casos a proposta pode ser aberta ou exportada. Explicitar que abrir o original delega sua segurança ao Office. Provar a política com arquivos reais, incluindo conteúdo ativo em contêiner de extensão permitida.
5. **O recorte e os spikes deixam a entrega de edição em aberto.** A pessoa só lê, anota e salva propostas. S4 ensaia DOCX/XLSX, mas a matriz promete propostas também em PDF, PPTX e TXT. Antes de comprometer essa matriz, fechar o fluxo para edição pela pessoa e exigir uma ida e volta por formato prometido, no app instalado e sem Python, com conteúdo preservado além da alteração solicitada. Cada falha precisa ter um corte explícito na matriz. A raiz extra também precisa funcionar nos caminhos de lançamento e retomada que serão anunciados.

## 2. Ajustes nas fatias

- **F1** Transacionar nó e associação e usar revisão do layout no save. O `reconcile` de `note-events.ts` esquece a inclusão assim que recebe o primeiro save que contém o nó.
- **F1** Invalidar a geração ao relocalizar, remover ou fechar, com checagem antes de publicar cada job. Em fechamento malsucedido, restaurar o acompanhamento.
- **F1** Em Localizar, comparar a revisão e pedir confirmação explícita se o arquivo escolhido tiver conteúdo diferente. Manter propostas e observações na base antiga.
- **F1** Testar no OneDrive seleção, foco e atualização sem hidratação implícita. Cobrir hidratação cancelada, desconexão durante a leitura e troca externa do arquivo.
- **F2** Tratar `file` na entrada do CLI antes da validação de credenciais. O catch atual só escreve no stderr. Fixar códigos de saída e semântica de `processing`, erro e cursor expirado, incluindo o transporte Windows.
- **F2** Dar prazo também ao job completo, limitar bytes da resposta após serializar e deduplicar extração sem compartilhar autorização de resultado entre sessões.
- **F3/F4** Definir com arquivos reais a diferença entre conteúdo vazio e conteúdo que o parser omitiu. Em XLSX, cobrir fórmula sem valor salvo e fórmula cujo valor salvo ficou desatualizado.
- **F5/F6** Exigir chave de idempotência enviada pelo cliente nas mutações, com escopo e conflito por payload. Simular resposta perdida após persistir `copy`, `propose` e comentário.
- **F5** Ligar a cópia ao card, agente e revisão de base. Definir retomada por sessão e expiração, registrar propostas separadamente e recuperar temporários órfãos após falha do app.
- **F6** Fixar revisão e trecho no pedido que a pessoa aprovou. Se o original avançar na fila, a leitura e a cópia para responder precisam usar a revisão aprovada ou exigir novo pedido.
- **F6** Reusar a entrega vinculada por geração de `componentDispatch` em `dispatcher.ts`. Validar origem e aresta até o envio e mostrar no card os estados pendente, entregue e incerto.

## 3. Recorte e decisões da pessoa

Atende leitura e observações com agentes, com limitações visíveis para PPTX e PDF digitalizado. Atende edição pelo agente via proposta, se cada formato passar nos testes. O fluxo descrito para a pessoa não inclui editar no card ou editar uma cópia própria e trazê-la de volta para revisão. Para uso de escritório, depender de instruções ao agente para editar e do Office para conferir são escolhas de produto.

A pessoa precisa decidir se aceita edição mediada pelo agente e salvamento em novo arquivo, ou se precisa editar diretamente e salvar no original. Também precisa confirmar os formatos que devem ter edição desde a primeira entrega, se slides em texto e PDFs digitalizados sem extração atendem seu uso, e se observações só no staticCore servem para a colaboração com quem recebe o arquivo.

## 4. Veredito

**Não.** Fechar o recorte com a pessoa e condicionar a matriz a provas de captura, isolamento e edição por formato no app instalado.
