/**
 * Nexora AI — Catálogo inicial de modelos habilitados.
 *
 * ===========================================================================
 * ATENÇÃO: ESTES PREÇOS NÃO COBRAM NADA.
 * ===========================================================================
 * Os valores `promptUsd`/`completionUsd` abaixo são REFERÊNCIA HUMANA — servem
 * para documentar por que cada modelo foi colocado em cada categoria e para
 * conferência manual.
 *
 * A COBRANÇA REAL usa sempre o preço que o LibreChat busca ao vivo no provedor
 * (`processModelData` -> tokenConfig -> getMultiplier). Se o OpenRouter mudar
 * um preço, a cobrança acompanha automaticamente e a categoria é recalculada
 * por `categorizeByRate`. Nenhum número deste arquivo entra no débito de
 * créditos.
 *
 * Por isso: NÃO corrija preços aqui esperando mudar a cobrança. Atualize-os
 * apenas para manter a documentação honesta.
 *
 * ---------------------------------------------------------------------------
 * Origem dos dados: GET https://openrouter.ai/api/v1/models
 * Consultado em: 2026-12-16 (473 modelos no catálogo do provedor).
 * ---------------------------------------------------------------------------
 *
 * CRITÉRIO DE SELEÇÃO
 * -------------------
 * Dos 473 modelos oferecidos pelo OpenRouter, esta lista habilita um
 * subconjunto pequeno e deliberado. Foram excluídos:
 *
 *   - variantes `:batch`  — processamento assíncrono, incompatível com chat;
 *   - variantes `:tee`    — execução confidencial, com preço e disponibilidade
 *                           distintos;
 *   - variantes `:free`   — limitadas por taxa e sem garantia de serviço, o que
 *                           as torna inadequadas a um produto pago;
 *   - modelos de mídia    — geração de imagem, áudio, vídeo e embeddings, que
 *                           não são atendidos pela interface de chat;
 *   - versões `preview`   — identificadores instáveis.
 *
 * Isso cumpre a regra comercial de não habilitar modelos automaticamente só
 * porque aparecem no catálogo do provedor.
 */

const { CATEGORIES } = require('./plans');

/**
 * Modelos habilitados por padrão numa instalação nova.
 *
 * `minPlan` documenta o menor plano que alcança o modelo, considerando
 * categoria E teto de preço. É informativo: a autorização real é recalculada
 * por `authorizeModel` a partir do preço ao vivo.
 */
const DEFAULT_ENABLED_MODELS = Object.freeze([
  // ----- Econômicos (Free e acima) -----
  {
    id: 'mistralai/mistral-nemo',
    label: 'Mistral Nemo',
    provider: 'Mistral',
    category: CATEGORIES.ECONOMICO,
    minPlan: 'free',
    promptUsd: 0.029,
    completionUsd: 0.03,
    contextLength: 131_072,
  },
  {
    id: 'openai/gpt-oss-20b',
    label: 'GPT OSS 20B',
    provider: 'OpenAI',
    category: CATEGORIES.ECONOMICO,
    minPlan: 'free',
    promptUsd: 0.03,
    completionUsd: 0.13,
    contextLength: 131_072,
  },
  {
    id: 'google/gemma-3-27b-it',
    label: 'Gemma 3 27B',
    provider: 'Google',
    category: CATEGORIES.ECONOMICO,
    minPlan: 'free',
    promptUsd: 0.08,
    completionUsd: 0.16,
    contextLength: 131_072,
  },
  {
    id: 'deepseek/deepseek-v4-flash',
    label: 'DeepSeek V4 Flash',
    provider: 'DeepSeek',
    category: CATEGORIES.ECONOMICO,
    minPlan: 'free',
    promptUsd: 0.09,
    completionUsd: 0.18,
    contextLength: 1_048_576,
  },
  {
    id: 'mistralai/mistral-small-3.2-24b-instruct',
    label: 'Mistral Small 3.2',
    provider: 'Mistral',
    category: CATEGORIES.ECONOMICO,
    minPlan: 'free',
    promptUsd: 0.075,
    completionUsd: 0.2,
    contextLength: 131_072,
  },

  // ----- Avançados dentro do teto do Basic (<= 4 USD/M de saída) -----
  {
    id: 'deepseek/deepseek-chat',
    label: 'DeepSeek Chat',
    provider: 'DeepSeek',
    category: CATEGORIES.AVANCADO,
    minPlan: 'basic',
    promptUsd: 0.257,
    completionUsd: 1.029,
    contextLength: 163_840,
  },
  {
    id: 'google/gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash Lite',
    provider: 'Google',
    category: CATEGORIES.AVANCADO,
    minPlan: 'basic',
    promptUsd: 0.25,
    completionUsd: 1.5,
    contextLength: 1_048_576,
  },
  {
    id: 'mistralai/mistral-large-2512',
    label: 'Mistral Large',
    provider: 'Mistral',
    category: CATEGORIES.AVANCADO,
    minPlan: 'basic',
    promptUsd: 0.5,
    completionUsd: 1.5,
    contextLength: 262_144,
  },
  {
    id: 'openai/gpt-4.1-mini',
    label: 'GPT-4.1 Mini',
    provider: 'OpenAI',
    category: CATEGORIES.AVANCADO,
    minPlan: 'basic',
    promptUsd: 0.4,
    completionUsd: 1.6,
    contextLength: 1_047_576,
  },
  {
    id: 'openai/gpt-5-mini',
    label: 'GPT-5 Mini',
    provider: 'OpenAI',
    category: CATEGORIES.AVANCADO,
    minPlan: 'basic',
    promptUsd: 0.25,
    completionUsd: 2.0,
    contextLength: 400_000,
  },
  {
    id: 'deepseek/deepseek-r1-0528',
    label: 'DeepSeek R1',
    provider: 'DeepSeek',
    category: CATEGORIES.AVANCADO,
    minPlan: 'basic',
    promptUsd: 0.5,
    completionUsd: 2.15,
    contextLength: 163_840,
  },
  {
    id: 'google/gemini-3.7-flash',
    label: 'Gemini 3.7 Flash',
    provider: 'Google',
    category: CATEGORIES.AVANCADO,
    minPlan: 'basic',
    promptUsd: 0.75,
    completionUsd: 3.75,
    contextLength: 1_048_576,
  },

  // ----- Avançados que exigem Plus (teto do Basic é 4 USD/M) -----
  {
    id: 'openai/gpt-5.4-mini',
    label: 'GPT-5.4 Mini',
    provider: 'OpenAI',
    category: CATEGORIES.AVANCADO,
    minPlan: 'plus',
    promptUsd: 0.75,
    completionUsd: 4.5,
    contextLength: 400_000,
  },
  {
    id: 'anthropic/claude-haiku-4.5',
    label: 'Claude Haiku 4.5',
    provider: 'Anthropic',
    category: CATEGORIES.AVANCADO,
    minPlan: 'plus',
    promptUsd: 1.0,
    completionUsd: 5.0,
    contextLength: 200_000,
  },
  {
    id: 'mistralai/mistral-medium-3-5',
    label: 'Mistral Medium 3.5',
    provider: 'Mistral',
    category: CATEGORIES.AVANCADO,
    minPlan: 'plus',
    promptUsd: 1.5,
    completionUsd: 7.5,
    contextLength: 262_144,
  },
  {
    id: 'google/gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    provider: 'Google',
    category: CATEGORIES.AVANCADO,
    minPlan: 'plus',
    promptUsd: 1.5,
    completionUsd: 7.5,
    contextLength: 1_048_576,
  },

  // ----- Premium (somente Pro) -----
  {
    id: 'openai/gpt-5.2',
    label: 'GPT-5.2',
    provider: 'OpenAI',
    category: CATEGORIES.PREMIUM,
    minPlan: 'pro',
    promptUsd: 1.75,
    completionUsd: 14.0,
    contextLength: 400_000,
  },
  {
    id: 'anthropic/claude-sonnet-4.6',
    label: 'Claude Sonnet 4.6',
    provider: 'Anthropic',
    category: CATEGORIES.PREMIUM,
    minPlan: 'pro',
    promptUsd: 3.0,
    completionUsd: 15.0,
    contextLength: 1_000_000,
  },
  {
    id: 'openai/gpt-5.4',
    label: 'GPT-5.4',
    provider: 'OpenAI',
    category: CATEGORIES.PREMIUM,
    minPlan: 'pro',
    promptUsd: 2.5,
    completionUsd: 15.0,
    contextLength: 1_050_000,
  },
  {
    id: 'google/gemini-4-neon',
    label: 'Gemini 4 Neon',
    provider: 'Google',
    category: CATEGORIES.PREMIUM,
    minPlan: 'pro',
    promptUsd: 3.0,
    completionUsd: 15.0,
    contextLength: 1_048_576,
  },
]);

/**
 * Modelos do endpoint NATIVO da OpenAI, habilitados quando `OPENAI_API_KEY`
 * está configurada.
 *
 * Estes identificadores NÃO têm prefixo de provedor — a API da OpenAI usa
 * `gpt-4o-mini`, enquanto o mesmo modelo no OpenRouter é `openai/gpt-4o-mini`.
 * Os dois convivem: o preço de cada um é resolvido pelo regime do seu endpoint
 * (veja `resolveModelRates` em priceTable.js).
 *
 * Os preços abaixo foram conferidos nas tabelas nativas do LibreChat
 * (`packages/data-schemas/src/methods/tx.ts`), que são a fonte usada para
 * cobrar nestes endpoints. Continuam sendo referência humana.
 *
 * Observação: o acesso a cada modelo depende do nível da conta OpenAI do
 * administrador. Um modelo habilitado aqui para o qual a conta não tenha acesso
 * falhará na chamada ao provedor, não na autorização.
 */
const DEFAULT_ENABLED_OPENAI_MODELS = Object.freeze([
  {
    id: 'gpt-4o-mini',
    label: 'GPT-4o Mini',
    provider: 'OpenAI',
    category: CATEGORIES.ECONOMICO,
    minPlan: 'free',
    promptUsd: 0.15,
    completionUsd: 0.6,
    contextLength: 128_000,
  },
  {
    id: 'gpt-4.1-mini',
    label: 'GPT-4.1 Mini',
    provider: 'OpenAI',
    category: CATEGORIES.AVANCADO,
    minPlan: 'basic',
    promptUsd: 0.4,
    completionUsd: 1.6,
    contextLength: 1_047_576,
  },
  {
    id: 'gpt-5-mini',
    label: 'GPT-5 Mini',
    provider: 'OpenAI',
    category: CATEGORIES.AVANCADO,
    minPlan: 'basic',
    promptUsd: 0.25,
    completionUsd: 2.0,
    contextLength: 400_000,
  },
  {
    id: 'gpt-4.1',
    label: 'GPT-4.1',
    provider: 'OpenAI',
    category: CATEGORIES.AVANCADO,
    minPlan: 'plus',
    promptUsd: 2.0,
    completionUsd: 8.0,
    contextLength: 1_047_576,
  },
  {
    id: 'gpt-4o',
    label: 'GPT-4o',
    provider: 'OpenAI',
    category: CATEGORIES.AVANCADO,
    minPlan: 'plus',
    promptUsd: 2.5,
    completionUsd: 10.0,
    contextLength: 128_000,
  },
]);

/**
 * Apenas os identificadores, no formato que `authorizeModel` consome.
 *
 * Reúne o gateway e o endpoint nativo: um identificador habilitado continua
 * habilitado independentemente de qual endpoint o sirva, e o preço é resolvido
 * pelo regime correspondente.
 */
const DEFAULT_ENABLED_MODEL_IDS = Object.freeze([
  ...DEFAULT_ENABLED_MODELS.map((m) => m.id),
  ...DEFAULT_ENABLED_OPENAI_MODELS.map((m) => m.id),
]);

/**
 * Modelo padrão de uma instalação nova: o mais barato que funciona para todos
 * os planos, inclusive o Free.
 */
const DEFAULT_MODEL_ID = 'mistralai/mistral-nemo';

/**
 * Provedores apresentados na vitrine comercial. Derivado da lista habilitada,
 * para que a landing page nunca anuncie um provedor que a plataforma não serve.
 */
function listProviders(models = DEFAULT_ENABLED_MODELS) {
  return [...new Set(models.map((m) => m.provider))].sort();
}

/** Agrupa os modelos habilitados por categoria, para a vitrine e o painel. */
function groupByCategory(models = DEFAULT_ENABLED_MODELS) {
  const groups = {
    [CATEGORIES.ECONOMICO]: [],
    [CATEGORIES.AVANCADO]: [],
    [CATEGORIES.PREMIUM]: [],
  };
  for (const model of models) {
    if (groups[model.category]) {
      groups[model.category].push(model);
    }
  }
  return groups;
}

module.exports = {
  DEFAULT_ENABLED_MODELS,
  DEFAULT_ENABLED_OPENAI_MODELS,
  DEFAULT_ENABLED_MODEL_IDS,
  DEFAULT_MODEL_ID,
  listProviders,
  groupByCategory,
};
