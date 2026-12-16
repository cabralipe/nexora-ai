/**
 * Nexora AI — Autorização de modelo por plano.
 *
 * ESTE É O LIMITE DE SEGURANÇA COMERCIAL. Filtrar o seletor de modelos na
 * interface é conveniência; esta função é a regra. Toda rota que gera custo
 * precisa passar por aqui, porque o cliente pode enviar qualquer `model` no
 * corpo da requisição.
 *
 * PRINCÍPIO: FALHA FECHADA
 * ------------------------
 * Negar é o padrão. Um modelo só é liberado quando TODAS as condições abaixo
 * são afirmativamente verdadeiras:
 *
 *   1. O administrador habilitou o modelo explicitamente.
 *      (Aparecer no catálogo do provedor não habilita nada — o catálogo do
 *       OpenRouter traz centenas de modelos, inclusive caríssimos.)
 *   2. O preço real do modelo é conhecido.
 *      (Sem preço não há cobrança correta; sem cobrança correta não há oferta.)
 *   3. A categoria do modelo está liberada no plano.
 *   4. A taxa do modelo está dentro do teto de preço do plano.
 *
 * Qualquer dúvida — preço ausente, plano corrompido, catálogo vazio — resulta
 * em negação, nunca em liberação.
 */

const { categorizeByRate, effectiveRate, getPlan, assertPlan } = require('./plans');

/** Motivos de negação, estáveis para log, auditoria e mensagem ao usuário. */
const DENIAL_REASONS = Object.freeze({
  NO_MODEL: 'modelo_nao_informado',
  NOT_ENABLED: 'modelo_nao_habilitado',
  UNKNOWN_PRICE: 'preco_desconhecido',
  CATEGORY_BLOCKED: 'categoria_nao_incluida_no_plano',
  RATE_ABOVE_CAP: 'modelo_acima_do_teto_do_plano',
  INVALID_PLAN: 'plano_invalido',
});

/** Mensagens em português para o usuário final. Não vazam detalhe interno. */
const DENIAL_MESSAGES = Object.freeze({
  [DENIAL_REASONS.NO_MODEL]: 'Nenhum modelo foi informado na solicitação.',
  [DENIAL_REASONS.NOT_ENABLED]: 'Este modelo não está disponível na plataforma.',
  [DENIAL_REASONS.UNKNOWN_PRICE]:
    'Este modelo está temporariamente indisponível porque seu preço não pôde ser confirmado.',
  [DENIAL_REASONS.CATEGORY_BLOCKED]:
    'Este modelo não está incluído no seu plano. Faça upgrade para utilizá-lo.',
  [DENIAL_REASONS.RATE_ABOVE_CAP]:
    'Este modelo não está incluído no seu plano. Faça upgrade para utilizá-lo.',
  [DENIAL_REASONS.INVALID_PLAN]:
    'Não foi possível verificar seu plano. Tente novamente ou contate o suporte.',
});

/**
 * Normaliza a lista de modelos habilitados pelo administrador.
 *
 * Aceita `Set`, array ou objeto mapa (`{ 'modelo': true }`), porque a origem
 * pode ser configuração estática ou documento de banco.
 *
 * @param {Set<string>|string[]|Record<string, boolean>|null|undefined} enabled
 * @returns {Set<string>}
 */
function toEnabledSet(enabled) {
  if (enabled instanceof Set) {
    return enabled;
  }
  if (Array.isArray(enabled)) {
    return new Set(enabled);
  }
  if (enabled && typeof enabled === 'object') {
    return new Set(
      Object.entries(enabled)
        .filter(([, on]) => on === true)
        .map(([id]) => id),
    );
  }
  return new Set();
}

/**
 * Decide se um usuário em determinado plano pode usar determinado modelo.
 *
 * @param {object} params
 * @param {string} params.modelId identificador exato do modelo (ex.: 'openai/gpt-4o-mini')
 * @param {string|object} params.plan id do plano ou o objeto do plano
 * @param {Record<string, {prompt?: number, completion?: number}>} params.tokenConfig
 *        preços reais vindos do provedor, no formato do tokenConfig do LibreChat
 * @param {Set<string>|string[]|Record<string, boolean>} params.enabledModels
 *        modelos explicitamente habilitados pelo administrador
 * @param {Record<string, object>} [params.plans] catálogo de planos (para testes/override)
 * @returns {{allowed: boolean, reason?: string, message?: string, category?: string, rate?: number, planId?: string}}
 */
function authorizeModel({ modelId, plan, tokenConfig, enabledModels, plans }) {
  if (typeof modelId !== 'string' || modelId.trim() === '') {
    return deny(DENIAL_REASONS.NO_MODEL);
  }

  /** Resolve o plano. Um plano irrecuperável nega — jamais "libera por padrão". */
  let resolvedPlan;
  try {
    resolvedPlan = typeof plan === 'string' || plan == null ? getPlan(plan, plans) : plan;
    assertPlan(resolvedPlan);
  } catch {
    return deny(DENIAL_REASONS.INVALID_PLAN);
  }

  // 1. Habilitação explícita pelo administrador.
  const enabled = toEnabledSet(enabledModels);
  if (!enabled.has(modelId)) {
    return deny(DENIAL_REASONS.NOT_ENABLED, { planId: resolvedPlan.id });
  }

  // 2. Preço conhecido. Sem isso não há como cobrar corretamente.
  const rates = tokenConfig && typeof tokenConfig === 'object' ? tokenConfig[modelId] : undefined;
  const rate = effectiveRate(rates);
  if (rate == null) {
    return deny(DENIAL_REASONS.UNKNOWN_PRICE, { planId: resolvedPlan.id });
  }

  // 3. Categoria liberada no plano.
  const category = categorizeByRate(rates);
  if (category == null) {
    return deny(DENIAL_REASONS.UNKNOWN_PRICE, { planId: resolvedPlan.id });
  }
  if (!resolvedPlan.categories.includes(category)) {
    return deny(DENIAL_REASONS.CATEGORY_BLOCKED, { planId: resolvedPlan.id, category, rate });
  }

  // 4. Teto de preço do plano.
  if (rate > resolvedPlan.maxModelRateUsdPerMillion) {
    return deny(DENIAL_REASONS.RATE_ABOVE_CAP, { planId: resolvedPlan.id, category, rate });
  }

  return { allowed: true, planId: resolvedPlan.id, category, rate };
}

function deny(reason, extra = {}) {
  return {
    allowed: false,
    reason,
    message: DENIAL_MESSAGES[reason],
    ...extra,
  };
}

/**
 * Lista os modelos que um plano pode usar. Serve para montar o seletor da
 * interface e a vitrine comercial — sempre derivada da MESMA regra que
 * autoriza, para que a interface nunca mostre algo que o servidor negaria.
 *
 * @param {object} params
 * @param {string|object} params.plan
 * @param {Record<string, {prompt?: number, completion?: number}>} params.tokenConfig
 * @param {Set<string>|string[]|Record<string, boolean>} params.enabledModels
 * @param {Record<string, object>} [params.plans]
 * @returns {Array<{id: string, category: string, rate: number}>}
 */
function listAuthorizedModels({ plan, tokenConfig, enabledModels, plans }) {
  const enabled = toEnabledSet(enabledModels);
  const authorized = [];

  for (const modelId of enabled) {
    const result = authorizeModel({ modelId, plan, tokenConfig, enabledModels: enabled, plans });
    if (result.allowed) {
      authorized.push({ id: modelId, category: result.category, rate: result.rate });
    }
  }

  // Do mais barato para o mais caro: é a ordem útil tanto na interface quanto
  // no roteamento automático.
  return authorized.sort((a, b) => a.rate - b.rate || a.id.localeCompare(b.id));
}

module.exports = {
  DENIAL_REASONS,
  DENIAL_MESSAGES,
  toEnabledSet,
  authorizeModel,
  listAuthorizedModels,
};
