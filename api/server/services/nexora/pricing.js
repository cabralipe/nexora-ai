/**
 * Nexora AI — Conversão monetária e matemática de créditos.
 *
 * ESTE É O ÚNICO LUGAR onde dinheiro vira crédito e vice-versa.
 * Nenhum outro módulo deve multiplicar ou dividir por câmbio.
 *
 * ---------------------------------------------------------------------------
 * CADEIA DE UNIDADES (verificada no código do LibreChat v0.8.9)
 * ---------------------------------------------------------------------------
 * 1. OpenRouter `/api/v1/models` devolve `pricing.prompt` em USD POR TOKEN.
 * 2. `processModelData` (packages/api/src/utils/tokens.ts) multiplica por 1e6,
 *    produzindo a taxa em USD POR MILHÃO DE TOKENS.
 * 3. `getMultiplier` (packages/data-schemas/src/methods/tx.ts) devolve essa taxa.
 * 4. `createTransaction` calcula  tokens * taxa  e debita de `Balance.tokenCredits`.
 *
 * Logo:  tokens * (USD / 1e6 tokens) = USD * 1e-6  =>  1 tokenCredit = 1 micro-USD.
 * Isso confirma o comentário nativo em schema/balance.ts:
 *   "1000 tokenCredits = 1 mill ($0.001 USD)".
 *
 * Portanto: 1 USD = 1.000.000 créditos. Esta constante é a âncora do sistema.
 * ---------------------------------------------------------------------------
 *
 * POLÍTICA DE FALHA: conforme a regra comercial "em caso de falha na precificação
 * ou no controle financeiro, bloqueie a chamada em vez de liberar consumo
 * ilimitado", toda função aqui valida suas entradas e LANÇA em vez de devolver
 * um valor silenciosamente errado. Chamadores devem deixar o erro subir.
 */

/** 1 USD = 1.000.000 tokenCredits (1 crédito = 1 micro-USD). Não alterar. */
const CREDITS_PER_USD = 1_000_000;

/**
 * Versão do esquema de precificação. Incrementar sempre que a semântica da
 * conversão mudar, para que transações antigas continuem interpretáveis.
 */
const PRICING_VERSION = 1;

/** Valores padrão do câmbio, sobrescrevíveis por variável de ambiente. */
const FX_DEFAULTS = {
  /** Quantos reais custa 1 dólar. */
  brlPerUsd: 5.4,
  /**
   * Margem de segurança cambial, em %. Encarece o dólar artificialmente ao
   * conceder créditos, protegendo a margem contra desvalorização do real
   * dentro do ciclo de assinatura.
   */
  safetyMarginPct: 8,
};

function parseNumericEnv(raw, fallback) {
  if (raw == null || `${raw}`.trim() === '') {
    return fallback;
  }
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Lê a configuração cambial vigente.
 *
 * O administrador altera via `NEXORA_BRL_PER_USD` e `NEXORA_FX_SAFETY_MARGIN_PCT`.
 * O valor é deliberadamente estático (não busca cotação online) para que o custo
 * de um ciclo seja determinístico e auditável; a atualização é uma decisão
 * comercial explícita, não um efeito colateral de rede.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{brlPerUsd: number, safetyMarginPct: number, version: number, source: string}}
 */
function getFxConfig(env = process.env) {
  const brlPerUsd = parseNumericEnv(env.NEXORA_BRL_PER_USD, FX_DEFAULTS.brlPerUsd);
  const safetyMarginPct = parseNumericEnv(
    env.NEXORA_FX_SAFETY_MARGIN_PCT,
    FX_DEFAULTS.safetyMarginPct,
  );

  return {
    brlPerUsd,
    safetyMarginPct,
    version: PRICING_VERSION,
    source:
      env.NEXORA_BRL_PER_USD != null && `${env.NEXORA_BRL_PER_USD}`.trim() !== ''
        ? 'env'
        : 'default',
  };
}

/**
 * Valida a configuração cambial. Lança se inutilizável — um câmbio inválido
 * jamais deve virar "crédito infinito".
 *
 * @param {{brlPerUsd: number, safetyMarginPct: number}} fx
 */
function assertFxConfig(fx) {
  if (!fx || typeof fx !== 'object') {
    throw new Error('[nexora/pricing] Configuração cambial ausente');
  }
  if (!Number.isFinite(fx.brlPerUsd) || fx.brlPerUsd <= 0) {
    throw new Error(
      `[nexora/pricing] brlPerUsd inválido: ${fx.brlPerUsd}. ` +
        'Defina NEXORA_BRL_PER_USD com um número maior que zero.',
    );
  }
  if (!Number.isFinite(fx.safetyMarginPct) || fx.safetyMarginPct < 0) {
    throw new Error(
      `[nexora/pricing] safetyMarginPct inválido: ${fx.safetyMarginPct}. ` +
        'Use um número maior ou igual a zero.',
    );
  }
}

/**
 * Câmbio efetivo usado para CONCEDER créditos: o dólar é encarecido pela margem
 * de segurança, de modo que o usuário receba menos créditos do que a cotação
 * nominal daria. Conservador por construção.
 *
 * @param {{brlPerUsd: number, safetyMarginPct: number}} fx
 * @returns {number} reais por dólar, já com a margem aplicada
 */
function effectiveBrlPerUsd(fx) {
  assertFxConfig(fx);
  return fx.brlPerUsd * (1 + fx.safetyMarginPct / 100);
}

/**
 * Converte um orçamento em reais na quantidade de créditos a conceder.
 *
 * Arredonda PARA BAIXO: nunca conceder uma fração de crédito a mais do que o
 * orçamento comporta.
 *
 * @param {number} brl valor em reais (ex.: 5.0 para R$ 5,00)
 * @param {{brlPerUsd: number, safetyMarginPct: number}} fx
 * @returns {number} créditos inteiros
 */
function brlToCredits(brl, fx) {
  if (!Number.isFinite(brl) || brl < 0) {
    throw new Error(`[nexora/pricing] Valor em reais inválido: ${brl}`);
  }
  const rate = effectiveBrlPerUsd(fx);
  const usd = brl / rate;
  return Math.floor(usd * CREDITS_PER_USD);
}

/**
 * Converte créditos em dólares. Conversão exata — créditos SÃO micro-dólares,
 * então aqui não há câmbio nem margem envolvidos.
 *
 * @param {number} credits
 * @returns {number} valor em USD
 */
function creditsToUsd(credits) {
  if (!Number.isFinite(credits)) {
    throw new Error(`[nexora/pricing] Créditos inválidos: ${credits}`);
  }
  return credits / CREDITS_PER_USD;
}

/**
 * Converte dólares em créditos. Arredonda PARA CIMA, porque esta direção é
 * usada para COBRAR: nunca cobrar menos do que o custo real.
 *
 * @param {number} usd
 * @returns {number} créditos inteiros
 */
function usdToCredits(usd) {
  if (!Number.isFinite(usd) || usd < 0) {
    throw new Error(`[nexora/pricing] Valor em dólares inválido: ${usd}`);
  }
  return Math.ceil(usd * CREDITS_PER_USD);
}

/**
 * Converte créditos consumidos no custo equivalente em reais, para exibição no
 * painel administrativo.
 *
 * Usa a cotação NOMINAL (sem a margem de segurança): a margem é um colchão
 * comercial na concessão, não um custo real incorrido. Misturar as duas coisas
 * faria a "margem de contribuição" do painel nunca fechar.
 *
 * @param {number} credits
 * @param {{brlPerUsd: number, safetyMarginPct: number}} fx
 * @returns {number} custo em reais
 */
function creditsToBrlCost(credits, fx) {
  assertFxConfig(fx);
  return creditsToUsd(credits) * fx.brlPerUsd;
}

/**
 * Monta o carimbo de precificação gravado junto de cada concessão/transação,
 * para que um valor histórico possa ser reinterpretado mesmo após o câmbio mudar.
 *
 * @param {{brlPerUsd: number, safetyMarginPct: number, version: number, source: string}} fx
 */
function buildPricingStamp(fx) {
  assertFxConfig(fx);
  return {
    pricingVersion: PRICING_VERSION,
    brlPerUsd: fx.brlPerUsd,
    fxSafetyMarginPct: fx.safetyMarginPct,
    effectiveBrlPerUsd: effectiveBrlPerUsd(fx),
    creditsPerUsd: CREDITS_PER_USD,
    stampedAt: new Date().toISOString(),
  };
}

module.exports = {
  CREDITS_PER_USD,
  PRICING_VERSION,
  FX_DEFAULTS,
  getFxConfig,
  assertFxConfig,
  effectiveBrlPerUsd,
  brlToCredits,
  creditsToUsd,
  usdToCredits,
  creditsToBrlCost,
  buildPricingStamp,
};
