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

/**
 * Métodos de precificação nativos do LibreChat, usados para os endpoints
 * próprios (openAI, anthropic, google...), cujos preços NÃO vêm do OpenRouter.
 *
 * São funções puras sobre tabelas estáticas: não tocam o banco, apesar de a
 * fábrica receber o mongoose. Criadas uma vez, sob demanda.
 */
let txMethods = null;
function getTxMethods() {
  if (txMethods == null) {
    const mongoose = require('mongoose');
    const { createTxMethods } = require('@librechat/data-schemas');
    const { matchModelName, findMatchingPattern } = require('@librechat/api');
    txMethods = createTxMethods(mongoose, { matchModelName, findMatchingPattern });
  }
  return txMethods;
}

/**
 * Preço de um modelo servido por um endpoint NATIVO do LibreChat.
 *
 * Cuidado essencial: `getMultiplier` nunca devolve "desconhecido" — para um
 * modelo que não reconhece, devolve o `defaultRate` de US$ 6,00 por milhão.
 * Aceitar esse número seria inventar um preço e cobrar errado em silêncio.
 *
 * Por isso a verificação acontece em `getValueKey`, que devolve `undefined`
 * quando o modelo não é reconhecido. Só com uma chave válida o preço é aceito.
 *
 * @param {string} modelId
 * @param {string} endpoint nome do endpoint nativo (ex.: 'openAI')
 * @returns {{prompt: number, completion: number}|null}
 */
function getNativeModelRates(modelId, endpoint) {
  try {
    const tx = getTxMethods();
    const valueKey = tx.getValueKey(modelId, endpoint);

    if (valueKey == null) {
      logger.warn?.('[nexora/priceTable] Modelo não reconhecido pelas tabelas nativas', {
        modelId,
        endpoint,
      });
      return null;
    }

    const prompt = tx.getMultiplier({ model: modelId, endpoint, tokenType: 'prompt' });
    const completion = tx.getMultiplier({ model: modelId, endpoint, tokenType: 'completion' });

    if (!Number.isFinite(prompt) || !Number.isFinite(completion)) {
      return null;
    }
    return { prompt, completion };
  } catch (error) {
    logger.error?.('[nexora/priceTable] Falha ao resolver preço nativo', {
      modelId,
      endpoint,
      message: error?.message,
    });
    return null;
  }
}

/**
 * Indica se o endpoint é o gateway OpenRouter, cujos preços são buscados no
 * provedor, em vez de um endpoint nativo com tabela estática.
 *
 * @param {string} [endpoint]
 */
function isGatewayEndpoint(endpoint) {
  return typeof endpoint === 'string' && endpoint.toLowerCase() === ENDPOINT_NAME.toLowerCase();
}

/**
 * Resolve o preço de UM modelo, qualquer que seja o endpoint que o serve.
 *
 * É o ponto único consultado pela autorização. Unifica os dois regimes de
 * precificação do LibreChat:
 *
 *   - gateway OpenRouter → tabela buscada ao vivo, com IDs prefixados
 *     ('openai/gpt-4.1-mini');
 *   - endpoints nativos  → tabelas estáticas do LibreChat, com IDs simples
 *     ('gpt-4.1-mini').
 *
 * Devolve `null` quando o preço não pode ser confirmado. Quem chama DEVE negar.
 *
 * @param {{modelId: string, endpoint?: string}} params
 * @returns {Promise<{prompt: number, completion: number}|null>}
 */
async function resolveModelRates({ modelId, endpoint }) {
  if (typeof modelId !== 'string' || modelId.trim() === '') {
    return null;
  }

  // Endpoint nativo: tabela estática, sem rede.
  if (endpoint != null && !isGatewayEndpoint(endpoint)) {
    return getNativeModelRates(modelId, endpoint);
  }

  // Gateway: tabela buscada no provedor.
  const table = await getPriceTable();
  if (table == null) {
    return null;
  }
  const rates = table[modelId];
  if (rates == null) {
    return null;
  }
  return rates;
}

module.exports = {
  ENDPOINT_NAME,
  MODELS_URL,
  getPriceTable,
  fetchPriceTable,
  resetPriceTableMemo,
  getNativeModelRates,
  isGatewayEndpoint,
  resolveModelRates,
};
