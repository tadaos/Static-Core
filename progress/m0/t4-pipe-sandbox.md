# T4 — named pipe na sandbox do Codex

Status: passou com ressalva de ACL específica; ACL padrão falhou. Identidade Win32 no servidor ainda não capturada.

## Objetivo
Validar cliente Node dentro da sandbox padrão contra servidor fora dela, sem escalada nem ampliação de ACL.

## Reprodução
1. Claude (fora da sandbox): `node spike/pipe/server.cjs`.
2. Codex (sandbox padrão): `node spike/pipe/client.cjs ping`, depois `echo` e `ping --bad-token`.
3. Servidor usa ACL padrão do Node/Windows. Inspeção e variante restrita ainda pendentes.

Framing JSON-RPC 2.0 por linha, limite 64 KiB, deadline 3s no cliente e idle 5s no servidor. Token aleatório por execução em connection.json (ignorado pelo git); credencial de teste legível no workspace, não isolamento contra agentes com acesso ao repo. Não é protocolo de produção.

## Evidência
Código: spike/pipe/server.cjs e client.cjs. Nenhum resultado externo reivindicado antes de executar.

Servidor iniciado pelo Claude fora da sandbox, PID informado 6548. Cliente executado com sandbox padrão, sem escalada:

```text
node spike/pipe/client.cjs ping
{"code":"EPERM","message":"connect EPERM \\\\.\\pipe\\stcore-spike-m0"}
node spike/pipe/client.cjs echo
{"code":"EPERM","message":"connect EPERM \\\\.\\pipe\\stcore-spike-m0"}
node spike/pipe/client.cjs ping --bad-token
{"code":"EPERM","message":"connect EPERM \\\\.\\pipe\\stcore-spike-m0"}
whoami
laptop-bn1c5irl\\codexsandboxoffline
```

Os três testes falham antes de autenticação/RPC. Portanto a evidência positiva do pipe do Maestri NÃO se transfere ao pipe Node default. Não houve ampliação de permissões. O comando agrupado termina com whoami (exit 0); os clientes individualmente definem exit 2 para erro de conexão.

## Pendências
Conexão padrão/restrita, identidade real do cliente e semântica de ACL no Windows.

## Reteste com ACE específica (2026-10-20)
Claude executou externamente `inspect-acl.ps1 -GrantSandboxIdentity`, corrigindo o construtor .NET para a assinatura de 6 argumentos. Informou ACE `A;;0x12019f;;;...-1003` para a conta local CodexSandboxOffline, sem Everyone nem mudança de integrity label. Helper independente confirmou SD compartilhado pelas instâncias. Alteração feita somente no objeto de teste em execução.

Reteste dentro da sandbox padrão, sem escalada:
```json
{"clientPid":10136,"jsonrpc":"2.0","id":1,"result":{"pong":true,"serverPid":6548}}
{"clientPid":25048,"jsonrpc":"2.0","id":1,"result":"ação PT-BR — espaços 🧪"}
{"clientPid":16228,"jsonrpc":"2.0","id":1,"error":{"code":-32001,"message":"Unauthorized"}}
```
Conclusão: conexão/RPC/UTF-8 e rejeição de token inválido funcionam com ACE restrita à identidade sandbox. Não foi necessário label Low, RC ou FullControl para esta configuração. Não generalizar SID/conta fixos para todas as instalações. Servidor autentica token, mas não verifica PID/token Win32 do peer; clientPid é relatado pelo próprio cliente e não prova identidade ao servidor. O segredo no workspace tampouco isola agentes com leitura desse arquivo.

Pendência de produto: descobrir as identidades e privilégios necessários por modo de sandbox, aplicar ACL antes de anunciar prontidão, validar identidade do peer no lado servidor e usar armazenamento/entrega apropriados para credenciais.
