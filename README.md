# TECMON

## Contas permanentes D04

No Windows, use `pnpm.cmd dev:d04` com os binários PostgreSQL em `.local/pgsql/bin`. O comando usa um cluster de desenvolvimento exclusivo do projeto. Abra a URL de loopback exibida e selecione **Minha conta**. Cada conta tem três vagas. A opção **Iniciar** mantém o fluxo de convidado.

O servidor salva periodicamente as alterações e confirma checkpoints ao trocar de mapa ou sair. Use `node scripts/d04-backup.mjs backup dev` para gerar uma cópia sob demanda. O processo D04 agenda cópias enquanto está ativo. `node scripts/d04-backup.mjs restore dev <arquivo.enc>` restaura em um cluster separado. Preserve a chave de backup sob custódia privada e separada da cópia criptografada. A pasta `.local/d04/private` contém material sensível.

Para validar contas e a restauração com dados sintéticos, execute `pnpm build:server` e `node scripts/d04-check.mjs`. Para a interface, use `pnpm exec playwright test --config playwright.d04.config.ts`. Ambos os testes criam clusters isolados.

## Multiplayer local D03

Use `pnpm.cmd dev`, abra o endereço Vite em `127.0.0.1` e selecione **Iniciar**. Escolha um nome temporário e personalize o treinador. Abra outras janelas no mesmo computador com nomes diferentes para jogar juntos. Há até 25 vagas por mapa. Chat e sessão são temporários. A opção **Exploração local de diagnóstico** mantém o recorte D02.

O servidor usa o WebSocket local por meio do proxy Vite. O servidor confirma posição, colisão, portais e horário. Durante a reconexão a vaga fica reservada por até 120 segundos. Uma saída voluntária libera a vaga imediatamente.

Ao executar servidor e Vite separadamente, use a mesma `TECMON_REALTIME_PORT` fixa nos dois processos. Se mudar `TECMON_WEB_PORT`, informe o mesmo valor ao servidor para autorizar a origem local.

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
