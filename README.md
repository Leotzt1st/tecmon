# TECMON

Exploração local D02 de um jogo para navegador. Crie um treinador e explore a Vila de Alvorada, duas rotas e três interiores. O menu também oferece o diagnóstico gráfico da D01.

## Executar no Windows

Use Node.js 24.22.1 e pnpm 11.25.0.

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd dev
```

Abra o endereço de loopback exibido pelo Vite. Use Ctrl+C para encerrar os serviços. `pnpm.cmd dev:server` e `pnpm.cmd dev:web` iniciam os componentes separadamente. `TECMON_HTTP_PORT` e `TECMON_WEB_PORT` permitem escolher outras portas sem encerrar processos existentes. O WebSocket técnico usa uma porta efêmera por padrão. O menu usa o proxy local do Vite para consultar o HTTP.

Selecione **Iniciar**, personalize o treinador e confirme para explorar. Use WASD, setas ou os controles de toque. Shift solicita corrida quando autorizada. Pressione E junto às placas e Esc para pausar. A exploração e a aparência ficam na sessão aberta do navegador.

O **Perfil gráfico** nas configurações e na pausa alterna entre Normal e Econômico. O Econômico reduz efeitos decorativos e brilhos. A preferência não muda o renderizador nem as regras de movimento.

## Validação local

Use Node.js 24.22.1 e pnpm 11.25.0. No Windows, use `pnpm.cmd` se o PowerShell bloquear o shim `.ps1`.

```powershell
pnpm install --frozen-lockfile
pnpm lint
pnpm format:check
pnpm typecheck
pnpm validate:world
pnpm test
pnpm test:smoke
pnpm build
pnpm audit
pnpm exec playwright install chromium
pnpm test:e2e
```

Para abrir o canvas manualmente, execute `pnpm --filter @tecmon/web dev`. Pare o servidor com Ctrl+C. Os testes iniciam e encerram suas próprias instâncias em loopback.

Para validar PostgreSQL, use `pnpm test:db` com PowerShell 7 e o PostgreSQL portátil em `.local/pgsql`. Um caminho alternativo para os binários pode ser passado como `-PgBin` ao script `scripts/test-postgres.ps1`. O teste inicia um cluster de diagnóstico separado, usa credenciais efêmeras e deixa o dump sintético em `.local`.

Para repetir 100 ciclos em cada renderizador, execute `pnpm exec playwright test --config playwright.d02.config.ts`. O ensaio salva séries locais em `.local/d02/evidence/memory`.

Os relatórios ficam em `docs/d00`, `docs/d01` e `docs/d02` na cópia local. Consulte [direitos reservados](COPYRIGHT.md), [avisos de terceiros](THIRD_PARTY_NOTICES.md) e [procedência da arte](assets/PROVENANCE.md).
