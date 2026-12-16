/**
 * Nexora AI — Aplicação das regras de plano na requisição.
 *
 * ESTE É O PONTO ONDE A REGRA COMERCIAL VIRA EFEITO.
 *
 * Fica na cadeia da rota de chat DEPOIS de `buildEndpointOption` (quando o
 * modelo já foi resolvido, inclusive a partir de um modelSpec) e ANTES do
 * controller (antes de qualquer chamada ao provedor). Posicionado assim, o
 * cliente não consegue contornar a regra: mesmo que a interface mostre um
 * modelo indevido, ou que alguém envie um `model` arbitrário no corpo da
 * requisição, a decisão é tomada aqui, no servidor.
 *
 * O que ele NÃO faz: não verifica saldo. O saldo é verificado pelo mecanismo
 * nativo do LibreChat (`checkBalance`), que reserva créditos de forma atômica
 * e já trata concorrência. Duplicar isso aqui criaria duas fontes de verdade.
 */

const { handleError } = require('@librechat/api');
const { logger } = require('@librechat/data-schemas');
const { authorizeModel } = require('~/server/services/nexora/authorization');
const { getPriceTable } = require('~/server/services/nexora/priceTable');
const { DEFAULT_ENABLED_MODEL_IDS } = require('~/server/services/nexora/catalog');
const { DEFAULT_PLAN_ID } = require('~/server/services/nexora/plans');

/**
 * Lê o identificador do plano do usuário.
 *
 * Hoje a origem é o próprio documento do usuário. A atribuição de plano a
 * partir de assinatura confirmada é implementada na etapa de pagamentos; até
 * lá, toda conta é tratada como Free, que é o comportamento seguro.
 *
 * @param {object} req
 * @returns {string}
 */
function defaultGetPlanId(req) {
  const planId = req?.user?.nexoraPlanId;
  return typeof planId === 'string' && planId.trim() !== '' ? planId : DEFAULT_PLAN_ID;
}

/**
 * Lê a lista de modelos habilitados pelo administrador.
 *
 * Hoje usa o catálogo inicial versionado no código. A edição pelo painel
 * administrativo substitui esta função por uma leitura do banco, sem alterar o
 * resto da cadeia.
 *
 * @returns {Promise<string[]>}
 */
async function defaultGetEnabledModels() {
  return DEFAULT_ENABLED_MODEL_IDS;
}

/**
 * Extrai o modelo efetivo da requisição.
 *
 * Procura primeiro no `endpointOption`, que é o valor realmente enviado ao
 * provedor depois de o LibreChat aplicar modelSpecs e parâmetros; só então cai
 * no corpo bruto. A ordem importa: validar o corpo bruto deixaria passar um
 * modelo trocado por um modelSpec.
 *
 * @param {object} req
 * @returns {string|undefined}
 */
function resolveRequestedModel(req) {
  const body = req?.body ?? {};
  return (
    body?.endpointOption?.model_parameters?.model ??
    body?.endpointOption?.modelOptions?.model ??
    body?.model
  );
}

/**
 * Cria o middleware de aplicação de plano.
 *
 * As dependências são injetáveis para permitir teste sem banco nem rede.
 *
 * @param {object} [deps]
 * @param {(req: object) => string} [deps.getPlanId]
 * @param {() => Promise<string[]>} [deps.getEnabledModels]
 * @param {() => Promise<object|null>} [deps.getTokenConfig]
 */
function createNexoraEnforcePlan(deps = {}) {
  const getPlanId = deps.getPlanId ?? defaultGetPlanId;
  const getEnabledModels = deps.getEnabledModels ?? defaultGetEnabledModels;
  const getTokenConfig = deps.getTokenConfig ?? getPriceTable;

  return async function nexoraEnforcePlan(req, res, next) {
    const modelId = resolveRequestedModel(req);
    const planId = getPlanId(req);
    const userId = req?.user?.id ?? req?.user?._id?.toString();

    let tokenConfig;
    let enabledModels;
    try {
      [tokenConfig, enabledModels] = await Promise.all([getTokenConfig(), getEnabledModels(req)]);
    } catch (error) {
      // Falha ao resolver preços ou catálogo bloqueia a chamada. Liberar aqui
      // significaria consumo não contabilizado.
      logger.error('[nexora/enforcePlan] Falha ao resolver preços ou catálogo', {
        userId,
        message: error?.message,
      });
      return handleError(res, {
        text: 'Não foi possível validar o modelo solicitado no momento. Tente novamente em instantes.',
      });
    }

    if (tokenConfig == null) {
      logger.error('[nexora/enforcePlan] Tabela de preços indisponível; chamada bloqueada', {
        userId,
        modelId,
      });
      return handleError(res, {
        text: 'Não foi possível confirmar o preço do modelo. A chamada foi bloqueada por segurança.',
      });
    }

    const decision = authorizeModel({ modelId, plan: planId, tokenConfig, enabledModels });

    if (!decision.allowed) {
      logger.warn('[nexora/enforcePlan] Modelo negado', {
        userId,
        planId,
        modelId,
        reason: decision.reason,
      });
      return handleError(res, { text: decision.message });
    }

    // Disponibiliza a decisão para as etapas seguintes (contabilização,
    // limites de saída e contexto, registro de consumo).
    req.nexora = {
      ...(req.nexora ?? {}),
      planId: decision.planId,
      modelId,
      category: decision.category,
      rateUsdPerMillion: decision.rate,
    };

    return next();
  };
}

/** Instância padrão, pronta para uso nas rotas. */
const nexoraEnforcePlan = createNexoraEnforcePlan();

module.exports = {
  nexoraEnforcePlan,
  createNexoraEnforcePlan,
  resolveRequestedModel,
  defaultGetPlanId,
};
