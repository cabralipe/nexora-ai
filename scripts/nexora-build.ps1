<#
.SYNOPSIS
    Nexora AI — constrói a imagem e sobe a plataforma, gravando um log.

.DESCRIPTION
    Separa o build da subida de propósito:

      - `docker compose build --progress plain` produz log linha a linha, legível
        num arquivo (o modo interativo padrão usa códigos de terminal que viram
        lixo quando redirecionados);
      - `docker compose up -d` só roda se o build tiver êxito.

    `--progress` NÃO é aceito por `docker compose up` — apenas por `build`.
    Passá-lo ao `up` falha na hora com "unknown flag".

    Existe para permitir acompanhar um build longo: a primeira construção do
    LibreChat compila o front-end inteiro e passa de dez minutos.

.PARAMETER LogPath
    Arquivo de log. Padrão: build-nexora.log na raiz do projeto.
#>

[CmdletBinding()]
param(
    [string]$LogPath = ''
)

$ErrorActionPreference = 'Continue'

# ---------------------------------------------------------------------------
# Trava de energia: impede o Windows de suspender a máquina durante o build.
# ---------------------------------------------------------------------------
# Um build do zero passa de uma hora, e o Docker NÃO conta como atividade para
# o temporizador de ociosidade. Na bateria esta máquina suspende aos 45 min
# (`powercfg -q SCHEME_CURRENT SUB_SLEEP STANDBYIDLE`). Quando isso acontece no
# meio do `npm ci`, a VM do WSL2 congela junto e, ao voltar, a NAT dela já
# perdeu as conexões abertas: o npm morre com
#
#   npm error network Client network socket disconnected before secure TLS
#   connection was established
#
# que parece problema de rede e não é. Foi exatamente o que derrubou o build de
# 17/12 -> 18/12: os registros do npm mostram as duas tentativas separadas por
# 20h30 de relógio, numa etapa que deveria levar minutos.
#
# ES_SYSTEM_REQUIRED mantém o sistema acordado; ES_CONTINUOUS faz a marcação
# valer até ser revogada, em vez de só adiar o temporizador uma vez. A trava
# vale para a thread que a registra e some sozinha quando a thread termina —
# ou seja, ao fim deste script, inclusive se ele for interrompido. Por isso não
# há uma chamada de liberação: sair do processo já libera.
#
# ATENÇÃO: isto cobre apenas a suspensão por ociosidade. Fechar a tampa ou
# mandar suspender pelo menu continua suspendendo — não faça nem um nem outro
# enquanto o build roda.
$energia = Add-Type -PassThru -Name 'NexoraEnergia' -Namespace 'Nexora' -MemberDefinition @'
[DllImport("kernel32.dll", SetLastError = true)]
public static extern uint SetThreadExecutionState(uint esFlags);
'@

# Os valores vão em decimal de propósito: no Windows PowerShell 5.1 o literal
# 0x80000000 é lido como Int32 e vira -2147483648, e `[uint32]` sobre ele falha
# com "Valor era muito grande ou muito pequeno para UInt32".
$ES_CONTINUOUS      = [uint32]2147483648  # 0x80000000
$ES_SYSTEM_REQUIRED = [uint32]1           # 0x00000001

$raiz = Split-Path -Parent $PSScriptRoot
if ($LogPath -eq '') { $LogPath = Join-Path $raiz 'build-nexora.log' }

Set-Location $raiz

function Registrar([string]$texto) {
    $carimbo = Get-Date -Format 'HH:mm:ss'
    Add-Content -Path $LogPath -Value "[$carimbo] $texto" -Encoding utf8
}

Registrar '=== NEXORA: iniciando construcao da imagem ==='

if ($energia::SetThreadExecutionState($ES_CONTINUOUS -bor $ES_SYSTEM_REQUIRED) -eq 0) {
    Registrar 'AVISO: nao foi possivel impedir a suspensao automatica; mantenha a maquina ativa.'
} else {
    Registrar 'Suspensao automatica bloqueada ate o fim deste script.'
}

Write-Host "Acompanhe com: Get-Content -Wait -Tail 20 '$LogPath'"

# ATENÇÃO À POSIÇÃO DE --progress: é uma flag GLOBAL do compose e precisa vir
# ANTES do subcomando. `docker compose build --progress plain` apenas avisa e
# ignora, caindo no modo interativo, cujos códigos de terminal viram lixo
# ilegível num arquivo de log. `docker compose --progress plain build` é o certo.
#
# 2>&1 une a saída do BuildKit (que vai para stderr) ao log.
& docker compose --progress plain build 2>&1 | ForEach-Object {
    Add-Content -Path $LogPath -Value $_ -Encoding utf8
}
$codigoBuild = $LASTEXITCODE

if ($codigoBuild -ne 0) {
    Registrar "=== NEXORA: BUILD FALHOU (codigo $codigoBuild) ==="
    exit $codigoBuild
}

Registrar '=== NEXORA: build concluido; subindo os servicos ==='

& docker compose up -d 2>&1 | ForEach-Object {
    Add-Content -Path $LogPath -Value $_ -Encoding utf8
}
$codigoUp = $LASTEXITCODE

if ($codigoUp -ne 0) {
    Registrar "=== NEXORA: SUBIDA FALHOU (codigo $codigoUp) ==="
    exit $codigoUp
}

Registrar '=== NEXORA: CONCLUIDO ==='
exit 0
