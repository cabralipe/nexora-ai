/**
 * Nexora AI — Acesso à tabela de preços reais dos modelos.
 *
 * A autorização por plano precisa saber o preço de um modelo ANTES de a
 * requisição seguir para o provedor. O LibreChat busca esses preços e os guarda
 * em `tokenConfigCache`, mas só durante a inicialização do cliente — que ocorre
 * DEPOIS do nosso middleware na cadeia da rota.
 *
 * Este módulo resolve isso lendo a mesma tabela e, se ela ainda estiver fria,
 * preenchendo-a com a MESMA função de conversão que o LibreChat usa
 * (`processModelData`). Reaproveitar essa função é deliberado: a conversão
 * (USD por token -> USD por milhão de tokens) é a parte sensível e não deve ser
 * reescrita aqui.
 *
 * POLÍTICA DE FALHA: se o preço não puder ser obtido, este módulo devolve
 * `null`. Quem chama DEVE negar a requisição. Nunca devolvemos preços
 * aproximados, estimados ou vindos do catálogo estático — um preço errado
 * produz cobrança errada, e cobrança errada é pior do que indisponibilidade.
 */

const axios = require('axios');
const { logger } = require('@librechat/data-schemas');
const { processModelData, tokenConfigCache } = require('@librechat/api');

/**
 * Nome do endpoint, exatamente como em librechat.yaml.
 *
 * Também é a chave do cache da tabela de preços. Isso só vale enquanto o
 * endpoint NÃO definir um bloco `headers` — veja a explicação em
 * librechat.yaml. Se alguém adicionar headers, a chave vira `OpenRouter:<id>`
 * e esta leitura deixa de encontrar a tabela.
 *
 * PREMISSA: INSTALAÇÃO DE TENANT ÚNICO.
 * `getTokenConfigKey` só devolve o nome puro do endpoint quando não há
 * `tenantId`; havendo um, devolve uma chave com escopo de tenant. Este módulo
 * lê E escreve na chave sem escopo, o que é correto para uma instalação única
 * como esta. Ao adotar multi-tenant, a chave aqui precisa passar a considerar
 * o tenant, senão todos os tenants compartilhariam uma tabela só.
 */
const ENDPOINT_NAME = 'OpenRouter';
const MODELS_URL = 'https://openrouter.ai/api/v1/models';

/** Quanto tempo a cópia em processo é considerada fresca. */
const MEMO_TTL_MS = 10 * 60 * 1000;

/** Cópia em processo, para não bater no cache compartilhado a cada requisição. */
let memo = { table: null, at: 0 };

/** Busca em voo compartilhada, para evitar uma tempestade de requisições. */
let inFlight = null;

/** Limpa o estado em memória. Exposto para os testes. */
function resetPriceTableMemo() {
  memo = { table: null, at: 0 };
  inFlight = null;
}

function isUsableTable(table) {
  return table != null && typeof table === 'object' && Object.keys(table).length > 0;
}

/**
 * Busca o catálogo no provedor e converte para a tabela de preços.
 *
 * @returns {Promise<Record<string, {prompt?: number, completion?: number}>|null>}
 */
async function fetchPriceTable() {
  const apiKey = process.env.OPENROUTER_KEY;
  try {
    const headers = { Accept: 'application/json' };
    // O endpoint /models do OpenRouter é público; a chave, quando presente,
    // apenas permite respostas específicas da conta.
    if (apiKey && apiKey.trim() !== '') {
      headers.Authorization = `Bearer ${apiKey}`;
    }

    const response = await axios.get(MODELS_URL, { headers, timeout: 20_000 });
    // Mesma conversão usada pelo LibreChat para cobrar.
    const table = processModelData(response.data);

    if (!isUsableTable(table)) {
      logger.error?.('[nexora/priceTable] Provedor devolveu catálogo vazio');
      return null;
    }

    await tokenConfigCache().set(ENDPOINT_NAME, table);
    logger.info?.(
      `[nexora/priceTable] Tabela de preços carregada: ${Object.keys(table).length} modelos`,
    );
    return table;
  } catch (error) {
    logger.error?.('[nexora/priceTable] Falha ao obter preços do provedor', {
      message: error?.message,
    });
    return null;
  }
}

/**
 * Devolve a tabela de preços vigente, ou `null` se ela não puder ser obtida.
 *
 * Ordem de resolução:
 *   1. cópia em processo, se ainda fresca;
 *   2. cache compartilhado do LibreChat (preenchido por ele ou por nós);
 *   3. busca no provedor.
 *
 * @returns {Promise<Record<string, {prompt?: number, completion?: number}>|null>}
 */
async function getPriceTable() {
  if (isUsableTable(memo.table) && Date.now() - memo.at < MEMO_TTL_MS) {
    return memo.table;
  }

  try {
    const cached = await tokenConfigCache().get(ENDPOINT_NAME);
    if (isUsableTable(cached)) {
      memo = { table: cached, at: Date.now() };
      return cached;
    }
  } catch (error) {
    logger.warn?.('[nexora/priceTable] Falha ao ler o cache de preços', {
      message: error?.message,
    });
  }

  // Compartilha uma única busca entre requisições concorrentes.
  inFlight ??= fetchPriceTable().finally(() => {
    inFlight = null;
  });

  const table = await inFlight;
  if (isUsableTable(table)) {
    memo = { table, at: Date.now() };
    return table;
  }
  return null;
}

module.exports = {
  ENDPOINT_NAME,
  MODELS_URL,
  getPriceTable,
  fetchPriceTable,
  resetPriceTableMemo,
};
