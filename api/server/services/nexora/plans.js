/**
 * Nexora AI — Configuração comercial central (planos, limites, categorias).
 *
 * Este arquivo é a FONTE ÚNICA das regras comerciais. Alterar um preço, um
 * orçamento ou um limite aqui deve bastar: nenhum componente de interface
 * replica estes números.
 *
 * Os valores abaixo são as CONFIGURAÇÕES INICIAIS. O administrador os
 * sobrescreve em tempo de execução (persistidos em banco); este módulo
 * fornece o padrão e, principalmente, a VALIDAÇÃO — nenhuma configuração
 * administrativa pode produzir um plano incoerente.
 *
 * REGRA DE CATEGORIZAÇÃO
 * ----------------------
 * Modelos NÃO são categorizados por nome. Nomes de modelo mudam, e cravar uma
 * lista de nomes significaria inventar catálogo. A categoria é derivada do
 * PREÇO REAL informado pelo provedor (taxa de completion em USD por milhão de
 * tokens, exatamente a taxa que o LibreChat usa para cobrar). Isso mantém a
 * classificação correta automaticamente quando o OpenRouter muda preços ou
 * lança modelos novos.
 */

const { brlToCredits } = require('./pricing');

/** Categorias comerciais expostas ao usuário. */
const CATEGORIES = Object.freeze({
  ECONOMICO: 'economico',
  AVANCADO: 'avancado',
  PREMIUM: 'premium',
});

/**
 * Fronteiras de categoria, em USD por milhão de tokens de SAÍDA (completion).
 * A saída é usada por ser a parcela dominante do custo na maioria dos modelos.
 *
 * Um modelo é "econômico" até 1 USD/M, "avançado" até 10 USD/M e "premium"
 * acima disso.
 */
const CATEGORY_THRESHOLDS = Object.freeze({
  /** Até este valor (inclusive), o modelo é econômico. */
  economicoMaxUsdPerMillion: 1.0,
  /** Até este valor (inclusive), o modelo é avançado. Acima, é premium. */
  avancadoMaxUsdPerMillion: 10.0,
});

/**
 * Planos comerciais iniciais.
 *
 * - `priceBRL`         — mensalidade cobrada do assinante.
 * - `apiBudgetBRL`     — teto de custo de API por ciclo. É o que vira crédito.
 * - `categories`       — categorias de modelo liberadas.
 * - `maxModelRateUsdPerMillion` — teto de preço por modelo. Diferencia Basic de
 *   Plus sem precisar listar nomes: ambos acessam "avançados", mas o Plus
 *   alcança modelos avançados mais caros.
 * - `oneTimeGrant`     — se os créditos são concedidos uma única vez (Free) ou
 *   renovados a cada ciclo.
 */
const DEFAULT_PLANS = Object.freeze({
  free: Object.freeze({
    id: 'free',
    name: 'Free',
    priceBRL: 0,
    apiBudgetBRL: 0.3,
    categories: Object.freeze([CATEGORIES.ECONOMICO]),
    maxModelRateUsdPerMillion: 1.0,
    oneTimeGrant: true,
    limits: Object.freeze({
      maxOutputTokens: 1024,
      maxContextTokens: 16_000,
      requestsPerMinute: 4,
      requestsPerDay: 40,
      fileUploadsPerCycle: 0,
      maxFileSizeMB: 0,
    }),
  }),
  basic: Object.freeze({
    id: 'basic',
    name: 'Basic',
    priceBRL: 19.9,
    apiBudgetBRL: 5.0,
    categories: Object.freeze([CATEGORIES.ECONOMICO, CATEGORIES.AVANCADO]),
    maxModelRateUsdPerMillion: 4.0,
    oneTimeGrant: false,
    limits: Object.freeze({
      maxOutputTokens: 4096,
      maxContextTokens: 64_000,
      requestsPerMinute: 10,
      requestsPerDay: 300,
      fileUploadsPerCycle: 20,
      maxFileSizeMB: 5,
    }),
  }),
  plus: Object.freeze({
    id: 'plus',
    name: 'Plus',
    priceBRL: 39.9,
    apiBudgetBRL: 12.0,
    categories: Object.freeze([CATEGORIES.ECONOMICO, CATEGORIES.AVANCADO]),
    maxModelRateUsdPerMillion: 12.0,
    oneTimeGrant: false,
    limits: Object.freeze({
      maxOutputTokens: 8192,
      maxContextTokens: 128_000,
      requestsPerMinute: 20,
      requestsPerDay: 800,
      fileUploadsPerCycle: 100,
      maxFileSizeMB: 20,
    }),
  }),
  pro: Object.freeze({
    id: 'pro',
    name: 'Pro',
    priceBRL: 69.9,
    apiBudgetBRL: 22.0,
    categories: Object.freeze([CATEGORIES.ECONOMICO, CATEGORIES.AVANCADO, CATEGORIES.PREMIUM]),
    /**
     * Sem teto por modelo, mas isso NÃO significa catálogo aberto: o modelo
     * ainda precisa estar explicitamente habilitado pelo administrador.
     */
    maxModelRateUsdPerMillion: Number.POSITIVE_INFINITY,
    oneTimeGrant: false,
    limits: Object.freeze({
      maxOutputTokens: 16_384,
      maxContextTokens: 200_000,
      requestsPerMinute: 30,
      requestsPerDay: 2000,
      fileUploadsPerCycle: 400,
      maxFileSizeMB: 50,
    }),
  }),
});

/** Ordem canônica, do menor para o maior. Usada em upgrade/downgrade e na vitrine. */
const PLAN_ORDER = Object.freeze(['free', 'basic', 'plus', 'pro']);

/** Plano atribuído a quem nunca assinou. */
const DEFAULT_PLAN_ID = 'free';

/**
 * Classifica um modelo em uma categoria comercial a partir do seu preço real.
 *
 * @param {{completion?: number, prompt?: number}} rates taxas em USD por milhão
 *   de tokens, no formato que `processModelData` grava no tokenConfig.
 * @returns {string|null} a categoria, ou `null` se o preço for desconhecido.
 */
function pickRate(rates) {
  if (!rates || typeof rates !== 'object') {
    return null;
  }
  // A taxa de saída manda; se faltar, a de entrada serve de aproximação.
  if (Number.isFinite(rates.completion)) {
    return rates.completion;
  }
  if (Number.isFinite(rates.prompt)) {
    return rates.prompt;
  }
  return null;
}

function categorizeByRate(rates) {
  const rate = pickRate(rates);

  if (rate == null || rate < 0) {
    return null;
  }
  if (rate <= CATEGORY_THRESHOLDS.economicoMaxUsdPerMillion) {
    return CATEGORIES.ECONOMICO;
  }
  if (rate <= CATEGORY_THRESHOLDS.avancadoMaxUsdPerMillion) {
    return CATEGORIES.AVANCADO;
  }
  return CATEGORIES.PREMIUM;
}

/**
 * Taxa efetiva de um modelo, usada para comparar com o teto do plano.
 *
 * @param {{completion?: number, prompt?: number}} rates
 * @returns {number|null}
 */
function effectiveRate(rates) {
  const rate = pickRate(rates);
  return rate != null && rate >= 0 ? rate : null;
}

/**
 * Valida um plano. Lança se incoerente — uma configuração administrativa
 * inválida deve falhar na entrada, não virar comportamento imprevisível em
 * produção.
 *
 * @param {object} plan
 */
function assertPlan(plan) {
  if (!plan || typeof plan !== 'object') {
    throw new Error('[nexora/plans] Plano ausente ou inválido');
  }
  if (typeof plan.id !== 'string' || plan.id.trim() === '') {
    throw new Error('[nexora/plans] Plano sem id');
  }
  if (!Number.isFinite(plan.priceBRL) || plan.priceBRL < 0) {
    throw new Error(`[nexora/plans] Mensalidade inválida no plano ${plan.id}: ${plan.priceBRL}`);
  }
  if (!Number.isFinite(plan.apiBudgetBRL) || plan.apiBudgetBRL < 0) {
    throw new Error(`[nexora/plans] Orçamento de API inválido no plano ${plan.id}`);
  }
  if (!Array.isArray(plan.categories) || plan.categories.length === 0) {
    throw new Error(`[nexora/plans] Plano ${plan.id} não libera nenhuma categoria`);
  }
  const validCategories = Object.values(CATEGORIES);
  for (const category of plan.categories) {
    if (!validCategories.includes(category)) {
      throw new Error(`[nexora/plans] Categoria desconhecida no plano ${plan.id}: ${category}`);
    }
  }
  if (
    typeof plan.maxModelRateUsdPerMillion !== 'number' ||
    Number.isNaN(plan.maxModelRateUsdPerMillion) ||
    plan.maxModelRateUsdPerMillion < 0
  ) {
    throw new Error(`[nexora/plans] Teto de preço por modelo inválido no plano ${plan.id}`);
  }
  if (!plan.limits || typeof plan.limits !== 'object') {
    throw new Error(`[nexora/plans] Plano ${plan.id} sem limites definidos`);
  }
  const requiredLimits = ['maxOutputTokens', 'maxContextTokens', 'requestsPerMinute'];
  for (const key of requiredLimits) {
    const value = plan.limits[key];
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`[nexora/plans] Limite ${key} inválido no plano ${plan.id}`);
    }
  }
  /**
   * Regra comercial inegociável: um plano pago não pode gastar mais em API do
   * que arrecada. Um plano gratuito pode (é custo de aquisição), mas um plano
   * cobrado com orçamento acima da mensalidade queima caixa a cada assinante.
   */
  if (plan.priceBRL > 0 && plan.apiBudgetBRL >= plan.priceBRL) {
    throw new Error(
      `[nexora/plans] Plano ${plan.id} tem orçamento de API (R$ ${plan.apiBudgetBRL}) ` +
        `maior ou igual à mensalidade (R$ ${plan.priceBRL}): margem negativa.`,
    );
  }
}

/**
 * Devolve o plano pelo id, já validado. Cai no plano padrão quando o id é
 * desconhecido — um usuário com plano corrompido recebe o MENOR plano, nunca
 * o maior.
 *
 * @param {string} planId
 * @param {Record<string, object>} [plans]
 */
function getPlan(planId, plans = DEFAULT_PLANS) {
  const plan = plans[planId] ?? plans[DEFAULT_PLAN_ID];
  assertPlan(plan);
  return plan;
}

/**
 * Créditos concedidos a cada ciclo do plano, derivados do orçamento em reais.
 *
 * @param {object} plan
 * @param {{brlPerUsd: number, safetyMarginPct: number}} fx
 * @returns {number}
 */
function planCycleCredits(plan, fx) {
  assertPlan(plan);
  return brlToCredits(plan.apiBudgetBRL, fx);
}

/**
 * Margem de contribuição bruta do plano, por assinante e por ciclo, assumindo
 * consumo integral do orçamento de API.
 *
 * @param {object} plan
 * @returns {number} em reais
 */
function planContributionMarginBRL(plan) {
  assertPlan(plan);
  return plan.priceBRL - plan.apiBudgetBRL;
}

/** Compara dois planos na ordem canônica. Negativo se `a` é menor que `b`. */
function comparePlans(aId, bId) {
  return PLAN_ORDER.indexOf(aId) - PLAN_ORDER.indexOf(bId);
}

module.exports = {
  CATEGORIES,
  CATEGORY_THRESHOLDS,
  DEFAULT_PLANS,
  PLAN_ORDER,
  DEFAULT_PLAN_ID,
  categorizeByRate,
  effectiveRate,
  assertPlan,
  getPlan,
  planCycleCredits,
  planContributionMarginBRL,
  comparePlans,
};
