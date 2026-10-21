# T8: Duas instâncias (uso + dev) convivendo

**Dono:** Claude Code #2 · **Status:** ✅ (2026-10-20)

## Como
- `spike/claude/t1e/instance.cjs` (Electron 44.9.2). `STCORE_INSTANCE` (padrão `stable` se empacotado, `dev` se não) define:
  `app.setName('staticCore-<inst>')`, `userData = %APPDATA%\staticCore-<inst>`, DB `node:sqlite` em userData, pipe `\.\pipe\stcore-<inst>-<user>` e o single-instance lock (que o Electron indexa por userData).
- Rodadas simultâneas: `stable` (6s) + `dev` (6s) + uma segunda `dev` (1s).

## Resultado (`spike/claude/t1e/t8/*.json`)
| Instância | lock | userData | pipe |
|---|---|---|---|
| stable | acquired | staticCore-stable | stcore-stable-tadao listening |
| dev | acquired (recebeu 1 sinal `second-instance`) | staticCore-dev | stcore-dev-tadao listening |
| dev (2ª) | **denied**, saiu sem tocar no DB/pipe | staticCore-dev | — |

## Regras para o M1
- A instância é escolhida **antes** de `requestSingleInstanceLock` e antes de qualquer acesso a userData.
- O nome do pipe inclui instância + usuário; a ACE da sandbox é aplicada por instância (T4).
- O build empacotado de uso diário = `stable`; electron-vite dev = `dev`. Reiniciar o main do dev não mata as sessões do stable.
- Ressalva: rodado com o binário do Electron (não empacotado) para as duas; o caminho de código é o mesmo do empacotado (T1). Falta testar o updater do stable com o dev aberto.
