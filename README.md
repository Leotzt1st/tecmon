# TECMON

Fundação de engenharia D00 de um jogo para navegador. O código executável deste repositório serve para diagnóstico técnico.

## Validação local

Use Node.js 24.22.1 e pnpm 11.25.0. No Windows, use `pnpm.cmd` se o PowerShell bloquear o shim `.ps1`.

```powershell
pnpm install --frozen-lockfile
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm test:smoke
pnpm build
pnpm audit
pnpm exec playwright install chromium
pnpm test:e2e
```

Para abrir o canvas manualmente, execute `pnpm --filter @tecmon/web dev`. Pare o servidor com Ctrl+C. Os testes iniciam e encerram suas próprias instâncias em loopback.

Para validar PostgreSQL, use `pnpm test:db` com PowerShell 7 e o PostgreSQL portátil em `.local/pgsql`. Um caminho alternativo para os binários pode ser passado como `-PgBin` ao script `scripts/test-postgres.ps1`. O teste inicia um cluster de diagnóstico separado, usa credenciais efêmeras e deixa o dump sintético em `.local`.

Os relatórios locais ficam em `docs/d00`. A licença definitiva do código e dos assets aguarda decisão do proprietário.
