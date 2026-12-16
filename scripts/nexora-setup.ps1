<#
.SYNOPSIS
    Nexora AI — configuração inicial do ambiente no Windows.

.DESCRIPTION
    Verifica os pré-requisitos e executa o configurador compartilhado
    (scripts/nexora-setup.mjs), que cria o .env e gera os segredos locais.

    A lógica de configuração NÃO está duplicada aqui: este script apenas
    confere o ambiente e delega, para que Windows, Linux e macOS produzam
    exatamente o mesmo resultado.

.PARAMETER OpenRouterKey
    Chave da API do OpenRouter. Se omitida, o .env é criado com o campo vazio
    e você preenche manualmente depois.

.PARAMETER ForceSecrets
    Regera os segredos mesmo que já estejam preenchidos.
    ATENÇÃO: invalida as sessões existentes e torna ilegíveis as credenciais
    já criptografadas no banco. Use apenas em ambiente descartável.

.EXAMPLE
    .\scripts\nexora-setup.ps1

.EXAMPLE
    .\scripts\nexora-setup.ps1 -OpenRouterKey "sk-or-v1-..."
#>

[CmdletBinding()]
param(
    [string]$OpenRouterKey = '',
    [switch]$ForceSecrets
)

$ErrorActionPreference = 'Stop'

$raiz = Split-Path -Parent $PSScriptRoot

Write-Host ''
Write-Host '  Nexora AI — verificação de pré-requisitos' -ForegroundColor Cyan
Write-Host ''

# --- Node.js -----------------------------------------------------------
$node = Get-Command node -ErrorAction SilentlyContinue
if ($null -eq $node) {
    Write-Host '  [FALTA] Node.js não encontrado.' -ForegroundColor Red
    Write-Host '          Instale a versão 20 ou superior: https://nodejs.org'
    exit 1
}

$versaoNode = (& node --version).TrimStart('v')
$maiorNode = [int]($versaoNode.Split('.')[0])
if ($maiorNode -lt 20) {
    Write-Host "  [FALTA] Node.js $versaoNode é antigo demais. Requer 20 ou superior." -ForegroundColor Red
    exit 1
}
Write-Host "  [ok]    Node.js $versaoNode" -ForegroundColor Green

# --- Docker ------------------------------------------------------------
# O Docker não é necessário para ESTE script, mas é para subir a plataforma.
# Avisamos agora para o problema não aparecer só no `docker compose up`.
$docker = Get-Command docker -ErrorAction SilentlyContinue
if ($null -eq $docker) {
    Write-Host '  [aviso] Docker não encontrado. Será necessário para executar a plataforma.' -ForegroundColor Yellow
    Write-Host '          https://www.docker.com/products/docker-desktop'
}
else {
    # `docker info` falha quando o Docker Desktop está instalado mas parado.
    $null = & docker info 2>&1
    if ($LASTEXITCODE -ne 0) {
        Write-Host '  [aviso] Docker instalado, mas o serviço não está em execução.' -ForegroundColor Yellow
        Write-Host '          Inicie o Docker Desktop antes de `docker compose up -d`.'
    }
    else {
        Write-Host '  [ok]    Docker em execução' -ForegroundColor Green
    }
}

# --- Espaço em disco ----------------------------------------------------
try {
    $unidade = (Get-Item $raiz).PSDrive.Name
    $livreGB = [math]::Round((Get-PSDrive $unidade).Free / 1GB, 1)
    if ($livreGB -lt 15) {
        Write-Host "  [aviso] Apenas $livreGB GB livres em ${unidade}:. As imagens e dependências pedem cerca de 15 GB." -ForegroundColor Yellow
    }
    else {
        Write-Host "  [ok]    $livreGB GB livres em ${unidade}:" -ForegroundColor Green
    }
}
catch {
    Write-Host '  [aviso] Não foi possível medir o espaço em disco.' -ForegroundColor Yellow
}

# --- Delega ao configurador compartilhado -------------------------------
$argumentos = @((Join-Path $PSScriptRoot 'nexora-setup.mjs'))
if ($OpenRouterKey -ne '') { $argumentos += "--openrouter-key=$OpenRouterKey" }
if ($ForceSecrets)        { $argumentos += '--force-secrets' }

& node @argumentos
exit $LASTEXITCODE
