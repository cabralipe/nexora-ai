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

const librechatApi = require('@librechat/api');
const { logger } = require('@librechat/data-schemas');
const { authorizeModel } = require('~/server/services/nexora/authorization');
const { resolveModelRates } = require('~/server/services/nexora/priceTable');
const { DEFAULT_ENABLED_MODEL_IDS } = require('~/server/services/nexora/catalog');
const { DEFAULT_PLAN_ID } = require('~/server/services/nexora/plans');

/**
 * Recusa a requisição com uma mensagem ao usuário.
 *
 * Usa o `handleError` do LibreChat quando ele está disponível e cai numa
 * resposta HTTP simples quando não está. O motivo é concreto: alguns testes do
 * próprio LibreChat mockam `@librechat/api` parcialmente, sem `handleError`.
 * Um middleware que decide sobre dinheiro não pode virar erro 500 porque uma
 * função auxiliar de formatação não existe — nesse cenário a recusa precisa
 * acontecer de qualquer forma, que é o comportamento seguro.
 *
 * @param {object} res
 * @param {string} text
 */
function recusar(res, text) {
  if (typeof librechatApi?.handleError === 'function') {
    return librechatApi.handleError(res, { text });
  }
  if (typeof res?.status === 'function') {
    return res.status(403).json({ error: text });
  }
  // Sem resposta utilizável, a recusa ainda precisa impedir a chamada paga.
  throw new Error(`[nexora/enforcePlan] Requisição recusada: ${text}`);
}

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
 * Extrai o endpoint que vai servir a requisição.
 *
 * Necessário porque os dois regimes de precificação do LibreChat dependem dele:
 * o gateway OpenRouter tem preços buscados ao vivo (IDs prefixados, como
 * `openai/gpt-4o-mini`), e os endpoints nativos têm tabelas estáticas (IDs
 * simples, como `gpt-4o-mini`). O mesmo modelo tem identificador diferente em
 * cada um, então resolver o preço sem saber o endpoint daria falso negativo.
 *
 * @param {object} req
 * @returns {string|undefined}
 */
function resolveRequestedEndpoint(req) {
  const body = req?.body ?? {};
  return body?.endpointOption?.endpoint ?? body?.endpoint ?? req?.params?.endpoint;
}

/**
 * Cria o middleware de aplicação de plano.
 *
 * As dependências são injetáveis para permitir teste sem banco nem rede.
 *
 * @param {object} [deps]
 * @param {(req: object) => string} [deps.getPlanId]
 * @param {(req: object) => Promise<string[]>} [deps.getEnabledModels]
 * @param {(params: {modelId: string, endpoint?: string}) =>
 *   Promise<{prompt?: number, completion?: number}|null>} [deps.getRates]
 */
function createNexoraEnforcePlan(deps = {}) {
  const getPlanId = deps.getPlanId ?? defaultGetPlanId;
  const getEnabledModels = deps.getEnabledModels ?? defaultGetEnabledModels;
  const getRates = deps.getRates ?? resolveModelRates;

  return async function nexoraEnforcePlan(req, res, next) {
    const modelId = resolveRequestedModel(req);
    const planId = getPlanId(req);
    const userId = req?.user?.id ?? req?.user?._id?.toString();

    /**
     * Requisição sem modelo no corpo é LEGÍTIMA e precisa passar.
     *
     * Dois casos reais:
     *   - POST /resume, que retoma uma geração já autorizada e por isso não
     *     repete o modelo;
     *   - agentes salvos, cujo modelo vem da configuração do próprio agente e
     *     só é resolvido adiante, em `initializeClient`.
     *
     * Negar aqui quebraria ambos. Verificado: bloquear este caminho fez 14
     * testes do LibreChat falharem (chat.contentFilter e chat.resumeContext),
     * porque nenhum deles envia `model` — o que confirma que a ausência do
     * campo é um estado normal, não um ataque.
     *
     * LACUNA CONHECIDA, REGISTRADA EM TODO.md: um agente salvo cujo modelo
     * tenha sido configurado acima do plano do usuário NÃO é barrado aqui,
     * porque neste ponto da cadeia o modelo ainda não existe. O portão
     * definitivo para esse caso é na resolução do agente (`initializeClient`),
     * e é o próximo incremento desta camada. O saldo, esse sim, continua
     * protegido pelo `checkBalance` nativo em qualquer caminho.
     */
    if (typeof modelId !== 'string' || modelId.trim() === '') {
      logger.debug?.('[nexora/enforcePlan] Requisição sem modelo explícito; segue para a cadeia', {
        userId,
        planId,
      });
      return next();
    }

    const endpoint = resolveRequestedEndpoint(req);

    let rates;
    let enabledModels;
    try {
      [rates, enabledModels] = await Promise.all([
        getRates({ modelId, endpoint }),
        getEnabledModels(req),
      ]);
    } catch (error) {
      // Falha ao resolver preços ou catálogo bloqueia a chamada. Liberar aqui
      // significaria consumo não contabilizado.
      logger.error?.('[nexora/enforcePlan] Falha ao resolver preços ou catálogo', {
        userId,
        message: error?.message,
      });
      return recusar(
        res,
        'Não foi possível validar o modelo solicitado no momento. Tente novamente em instantes.',
      );
    }

    if (rates == null) {
      logger.error?.('[nexora/enforcePlan] Preço indisponível; chamada bloqueada', {
        userId,
        modelId,
        endpoint,
      });
      return recusar(
        res,
        'Não foi possível confirmar o preço do modelo. A chamada foi bloqueada por segurança.',
      );
    }

    /**
     * `authorizeModel` recebe um mapa de preços. Como já resolvemos o preço
     * deste modelo pelo regime do seu endpoint, montamos um mapa de uma única
     * entrada. Isso mantém `authorizeModel` uma função pura e indiferente a
     * qual provedor serviu o preço.
     */
    const decision = authorizeModel({
      modelId,
      plan: planId,
      tokenConfig: { [modelId]: rates },
      enabledModels,
    });

    if (!decision.allowed) {
      logger.warn?.('[nexora/enforcePlan] Modelo negado', {
        userId,
        planId,
        modelId,
        reason: decision.reason,
      });
      return recusar(res, decision.message);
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
  resolveRequestedEndpoint,
  defaultGetPlanId,
};
