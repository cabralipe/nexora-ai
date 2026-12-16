#!/usr/bin/env bash
#
# Nexora AI — configuração inicial do ambiente (Linux e macOS).
#
# Verifica os pré-requisitos e executa o configurador compartilhado
# (scripts/nexora-setup.mjs), que cria o .env e gera os segredos locais.
#
# A lógica de configuração NÃO está duplicada aqui: este script apenas confere
# o ambiente e delega, para que Windows, Linux e macOS produzam exatamente o
# mesmo resultado.
#
# Uso:
#   ./scripts/nexora-setup.sh
#   ./scripts/nexora-setup.sh --openrouter-key=sk-or-v1-...
#   ./scripts/nexora-setup.sh --force-secrets
#
set -euo pipefail

DIR_SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RAIZ="$(dirname "$DIR_SCRIPT")"

VERDE='\033[32m'; AMARELO='\033[33m'; VERMELHO='\033[31m'; CIANO='\033[36m'; FIM='\033[0m'

printf '\n'
printf "${CIANO}  Nexora AI — verificação de pré-requisitos${FIM}\n"
printf '\n'

# --- Node.js ---------------------------------------------------------------
if ! command -v node >/dev/null 2>&1; then
  printf "${VERMELHO}  [FALTA] Node.js não encontrado.${FIM}\n"
  printf '          Instale a versão 20 ou superior: https://nodejs.org\n'
  exit 1
fi

VERSAO_NODE="$(node --version | sed 's/^v//')"
MAIOR_NODE="${VERSAO_NODE%%.*}"
if [ "$MAIOR_NODE" -lt 20 ]; then
  printf "${VERMELHO}  [FALTA] Node.js %s é antigo demais. Requer 20 ou superior.${FIM}\n" "$VERSAO_NODE"
  exit 1
fi
printf "${VERDE}  [ok]    Node.js %s${FIM}\n" "$VERSAO_NODE"

# --- Docker ----------------------------------------------------------------
# Não é necessário para ESTE script, mas é para subir a plataforma. Avisamos
# agora para o problema não aparecer só no `docker compose up`.
if ! command -v docker >/dev/null 2>&1; then
  printf "${AMARELO}  [aviso] Docker não encontrado. Será necessário para executar a plataforma.${FIM}\n"
  printf '          https://docs.docker.com/engine/install/\n'
elif ! docker info >/dev/null 2>&1; then
  printf "${AMARELO}  [aviso] Docker instalado, mas o serviço não está em execução.${FIM}\n"
  printf '          Inicie o Docker antes de `docker compose up -d`.\n'
else
  printf "${VERDE}  [ok]    Docker em execução${FIM}\n"
fi

# --- Espaço em disco -------------------------------------------------------
if command -v df >/dev/null 2>&1; then
  LIVRE_GB="$(df -Pk "$RAIZ" | awk 'NR==2 {printf "%.1f", $4/1048576}')"
  # `bc` nem sempre existe; a comparação inteira basta para um aviso.
  if [ "${LIVRE_GB%%.*}" -lt 15 ]; then
    printf "${AMARELO}  [aviso] Apenas %s GB livres. As imagens e dependências pedem cerca de 15 GB.${FIM}\n" "$LIVRE_GB"
  else
    printf "${VERDE}  [ok]    %s GB livres${FIM}\n" "$LIVRE_GB"
  fi
fi

# --- Delega ao configurador compartilhado ----------------------------------
exec node "$DIR_SCRIPT/nexora-setup.mjs" "$@"
