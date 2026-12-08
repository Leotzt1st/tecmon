[CmdletBinding()]
param(
    [string] $PgBin = (Join-Path $PSScriptRoot '../.local/pgsql/bin')
)

$ErrorActionPreference = 'Stop'
$PgBin = (Resolve-Path -LiteralPath $PgBin).ProviderPath
$localDir = Join-Path $PSScriptRoot '../.local'
$run = Join-Path $localDir ("db-" + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $run -Force
$data = Join-Path $run 'data'
$log = Join-Path $run 'postgres.log'
$dump = Join-Path $run 'synthetic.dump'
$passwordFile = Join-Path $run 'init-password'
$started = $false
$env:PGHOST = '127.0.0.1'
$env:PGHOSTADDR = $null
$env:PGCONNECT_TIMEOUT = '5'
$env:PGSSLMODE = 'disable'
$env:PGAPPNAME = 'tecmon-d00'
$env:PGOPTIONS = $null
$env:PGSERVICE = $null
$env:PGPASSWORD = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
$env:TECMON_DIAG_PASSWORD = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))

function Invoke-Postgres {
    param([string] $Executable, [string[]] $Arguments, [string] $Sql)
    $binary = Join-Path $PgBin "$Executable.exe"
    if ($PSBoundParameters.ContainsKey('Sql')) {
        $Sql | & $binary @Arguments
    } else {
        & $binary @Arguments
    }
    if ($LASTEXITCODE -ne 0) { throw "$Executable falhou (exit $LASTEXITCODE)." }
}

try {
    [IO.File]::WriteAllText($passwordFile, $env:PGPASSWORD)
    # O cluster é descartável; apenas a sincronização inicial é omitida.
    Invoke-Postgres initdb @('-D', $data, '-U', 'tecmon_bootstrap', '--encoding=UTF8', '--no-locale', '--no-sync', '--auth=scram-sha-256', "--pwfile=$passwordFile") | Out-Null
    Remove-Item -LiteralPath $passwordFile

    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    try { $env:PGPORT = $listener.LocalEndpoint.Port.ToString() } finally { $listener.Stop() }
    # Um console separado evita que o postmaster mantenha abertos os pipes do pnpm no Windows.
    $serverOptions = '"-h 127.0.0.1 -p {0} -c shared_buffers=32MB -c max_connections=12"' -f $env:PGPORT
    $startArgs = @('start', '-w', '-t', '20', '-D', ('"{0}"' -f $data), '-l', ('"{0}"' -f $log), '-o', $serverOptions)
    $control = Start-Process -FilePath (Join-Path $PgBin 'pg_ctl.exe') -ArgumentList $startArgs -WindowStyle Hidden -PassThru
    try {
        if (!$control.WaitForExit(25000)) {
            $control.Kill()
            throw 'pg_ctl excedeu o tempo de inicialização do diagnóstico.'
        }
        if ($control.ExitCode -ne 0) { throw "pg_ctl falhou (exit $($control.ExitCode)). Consulte postgres.log na pasta da rodada." }
    } finally {
        $control.Dispose()
    }
    $started = $true

    $env:PGUSER = 'tecmon_bootstrap'
    $env:PGDATABASE = 'postgres'
    $psql = @('-X', '-w', '-At', '-v', 'ON_ERROR_STOP=1')
    Invoke-Postgres psql $psql @'
\getenv dev_password TECMON_DIAG_PASSWORD
CREATE ROLE tecmon_dev LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'dev_password';
CREATE DATABASE tecmon_d00 OWNER tecmon_dev;
CREATE DATABASE tecmon_d00_restore OWNER tecmon_dev;
'@ | Out-Null

    $env:PGUSER = 'tecmon_dev'
    $env:PGDATABASE = 'tecmon_d00'
    $env:PGPASSWORD = $env:TECMON_DIAG_PASSWORD
    $result = Invoke-Postgres psql $psql @'
SELECT current_user || '|' || current_database() || '|' || host(inet_server_addr());
SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls FROM pg_roles WHERE rolname = current_user;
BEGIN;
CREATE TABLE d00_probe (id integer PRIMARY KEY, value text NOT NULL);
INSERT INTO d00_probe VALUES (1, 'synthetic');
COMMIT;
BEGIN;
INSERT INTO d00_probe VALUES (2, 'rollback');
ROLLBACK;
SELECT count(*) || '|' || min(value) FROM d00_probe;
'@
    if ($result -notcontains 'tecmon_dev|tecmon_d00|127.0.0.1' -or $result -notcontains 'f' -or $result -notcontains '1|synthetic') {
        throw 'Conectividade, privilégios ou transação fora da expectativa.'
    }
    $postmaster = [int](Get-Content -LiteralPath (Join-Path $data 'postmaster.pid') -TotalCount 1)
    "PostgreSQL loopback; usuário sem privilégios elevados; COMMIT e ROLLBACK verificados."
    "PostgreSQL working set (MiB): $([math]::Round((Get-Process -Id $postmaster).WorkingSet64 / 1MB, 1))"

    Invoke-Postgres pg_dump @('-w', '-Fc', '-f', $dump)
    if ((Get-Item -LiteralPath $dump).Length -le 0) { throw 'Dump vazio.' }

    $env:PGDATABASE = 'tecmon_d00_restore'
    Invoke-Postgres pg_restore @('-w', '--exit-on-error', '--no-owner', '-d', $env:PGDATABASE, $dump)
    $restored = Invoke-Postgres psql $psql 'SELECT count(*) || ''|'' || min(value) FROM d00_probe;'
    if ($restored -ne '1|synthetic') { throw 'Restauração diverge do dado sintético.' }
    "Dump sintético criado e restaurado: $((Get-Item -LiteralPath $dump).Length) bytes."
} finally {
    try {
        if ($started -or (Test-Path -LiteralPath (Join-Path $data 'postmaster.pid'))) {
            Invoke-Postgres pg_ctl @('stop', '-w', '-t', '20', '-m', 'fast', '-D', $data) | Out-Null
            "Cluster de diagnóstico encerrado."
        }
    } finally {
        if (Test-Path -LiteralPath $passwordFile) { Remove-Item -LiteralPath $passwordFile }
        $env:PGPASSWORD = $null
        $env:TECMON_DIAG_PASSWORD = $null
    }
}
