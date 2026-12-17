/**
 * Testes de coerência entre a configuração declarada e a matemática do sistema.
 *
 * Existem porque `librechat.yaml` guarda `balance.startBalance` como um número
 * literal, enquanto esse número É DERIVADO do orçamento do plano Free e do
 * câmbio. São duas fontes de verdade sobre dinheiro, e fontes duplicadas
 * divergem silenciosamente: bastaria alterar NEXORA_BRL_PER_USD e o yaml
 * passaria a conceder a quantidade errada de créditos, sem erro nenhum.
 *
 * Este arquivo transforma essa divergência em teste vermelho.
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const { brlToCredits, getFxConfig, CREDITS_PER_USD } = require('./pricing');
const { DEFAULT_PLANS } = require('./plans');
const {
  DEFAULT_ENABLED_MODELS,
  DEFAULT_MODEL_ID,
  DEFAULT_ENABLED_MODEL_IDS,
} = require('./catalog');
const { authorizeModel } = require('./authorization');

const raizProjeto = path.resolve(__dirname, '../../../..');
const caminhoYaml = path.join(raizProjeto, 'librechat.yaml');

/** Carrega o librechat.yaml real, não uma cópia de teste. */
function carregarConfig() {
  return yaml.load(fs.readFileSync(caminhoYaml, 'utf8'));
}

describe('coerência — startBalance do yaml x matemática dos planos', () => {
  test('librechat.yaml existe e é lido', () => {
    expect(fs.existsSync(caminhoYaml)).toBe(true);
    expect(carregarConfig()).toBeTruthy();
  });

  test('startBalance é exatamente o orçamento do Free convertido pelo câmbio padrão', () => {
    const config = carregarConfig();
    const esperado = brlToCredits(DEFAULT_PLANS.free.apiBudgetBRL, getFxConfig({}));

    expect(config.balance.startBalance).toBe(esperado);
  });

  test('o valor derivado é o 51.440 documentado no yaml', () => {
    // R$ 0,30 / (5,40 x 1,08) = US$ 0,0514403... -> 51.440 créditos (piso).
    expect(brlToCredits(0.3, getFxConfig({}))).toBe(51440);
  });

  test('o controle de saldo está ligado — sem ele não há cobrança', () => {
    const config = carregarConfig();
    expect(config.balance.enabled).toBe(true);
    expect(config.transactions.enabled).toBe(true);
  });

  test('a renovação automática está desligada: o Free concede uma única vez', () => {
    const config = carregarConfig();
    expect(config.balance.autoRefillEnabled).toBe(false);
    expect(DEFAULT_PLANS.free.oneTimeGrant).toBe(true);
  });

  test('há TTL de reserva, senão uma chamada interrompida prenderia créditos', () => {
    const config = carregarConfig();
    expect(config.balance.reservationTtlMs).toBeGreaterThan(0);
  });
});

describe('coerência — endpoint do OpenRouter', () => {
  test('o nome minúsculo bate com o enum FetchTokenConfig do LibreChat', () => {
    // É esta correspondência que faz o LibreChat buscar os PREÇOS REAIS.
    // Renomear o endpoint faria tudo ser cobrado pela taxa padrão (US$ 6/M).
    const config = carregarConfig();
    const endpoint = config.endpoints.custom.find((e) => e.name.toLowerCase() === 'openrouter');

    expect(endpoint).toBeDefined();
    expect(endpoint.name.toLowerCase()).toBe('openrouter');
  });

  test('models.fetch está ligado, senão não há tabela de preços', () => {
    const config = carregarConfig();
    const endpoint = config.endpoints.custom.find((e) => e.name.toLowerCase() === 'openrouter');

    expect(endpoint.models.fetch).toBe(true);
  });

  test('não há bloco headers — ele tornaria o cache de preços por usuário', () => {
    // Veja a explicação em librechat.yaml: com headers, getTokenConfigKey passa
    // a usar 'OpenRouter:<userId>' e a tabela fica fria a cada assinante novo.
    const config = carregarConfig();
    const endpoint = config.endpoints.custom.find((e) => e.name.toLowerCase() === 'openrouter');

    expect(endpoint.headers).toBeUndefined();
  });

  test('a chave vem de variável de ambiente, nunca literal', () => {
    const config = carregarConfig();
    const endpoint = config.endpoints.custom.find((e) => e.name.toLowerCase() === 'openrouter');

    expect(endpoint.apiKey).toBe('${OPENROUTER_KEY}');
  });

  test('o modelo padrão do endpoint é econômico e está habilitado', () => {
    const config = carregarConfig();
    const endpoint = config.endpoints.custom.find((e) => e.name.toLowerCase() === 'openrouter');

    for (const modelo of endpoint.models.default) {
      expect(DEFAULT_ENABLED_MODEL_IDS).toContain(modelo);
    }
  });

  test('o modelo de título é econômico — é uma chamada extra por conversa', () => {
    const config = carregarConfig();
    const endpoint = config.endpoints.custom.find((e) => e.name.toLowerCase() === 'openrouter');
    const titulo = DEFAULT_ENABLED_MODELS.find((m) => m.id === endpoint.titleModel);

    expect(titulo).toBeDefined();
    expect(titulo.category).toBe('economico');
  });
});

describe('coerência — catálogo x planos', () => {
  test('o modelo padrão é utilizável pelo plano Free', () => {
    // Uma instalação nova precisa conversar sem exigir assinatura.
    const tokenConfig = Object.fromEntries(
      DEFAULT_ENABLED_MODELS.map((m) => [
        m.id,
        { prompt: m.promptUsd, completion: m.completionUsd },
      ]),
    );

    const decisao = authorizeModel({
      modelId: DEFAULT_MODEL_ID,
      plan: 'free',
      tokenConfig,
      enabledModels: DEFAULT_ENABLED_MODEL_IDS,
    });

    expect(decisao.allowed).toBe(true);
  });

  test('o minPlan documentado de cada modelo confere com a autorização real', () => {
    // Impede que o catálogo prometa um acesso que o servidor recusaria.
    const tokenConfig = Object.fromEntries(
      DEFAULT_ENABLED_MODELS.map((m) => [
        m.id,
        { prompt: m.promptUsd, completion: m.completionUsd },
      ]),
    );

    for (const modelo of DEFAULT_ENABLED_MODELS) {
      const decisao = authorizeModel({
        modelId: modelo.id,
        plan: modelo.minPlan,
        tokenConfig,
        enabledModels: DEFAULT_ENABLED_MODEL_IDS,
      });

      expect({ id: modelo.id, permitido: decisao.allowed }).toEqual({
        id: modelo.id,
        permitido: true,
      });
    }
  });

  test('a categoria documentada confere com a derivada do preço', () => {
    const { categorizeByRate } = require('./plans');

    for (const modelo of DEFAULT_ENABLED_MODELS) {
      const derivada = categorizeByRate({
        prompt: modelo.promptUsd,
        completion: modelo.completionUsd,
      });
      expect({ id: modelo.id, categoria: derivada }).toEqual({
        id: modelo.id,
        categoria: modelo.category,
      });
    }
  });

  test('todo modelo habilitado tem identificador no formato do OpenRouter', () => {
    for (const modelo of DEFAULT_ENABLED_MODELS) {
      expect(modelo.id).toMatch(/^[a-z0-9-]+\/[a-zA-Z0-9._-]+$/);
      // Variantes suspensas: assíncronas, confidenciais e gratuitas.
      expect(modelo.id).not.toContain(':');
    }
  });

  test('não há identificadores duplicados no catálogo', () => {
    const ids = DEFAULT_ENABLED_MODELS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('coerência — a âncora de unidades não pode mudar sem aviso', () => {
  test('1 USD continua valendo 1.000.000 de créditos', () => {
    // Se esta constante mudar, TODO valor histórico em Balance e Transaction
    // passa a significar outra coisa. Alterar exige migração de dados.
    expect(CREDITS_PER_USD).toBe(1_000_000);
  });
});

describe('coerência — catálogo nativo da OpenAI x tabelas do LibreChat', () => {
  const { DEFAULT_ENABLED_OPENAI_MODELS } = require('./catalog');
  const { getNativeModelRates } = require('./priceTable');

  test('todo modelo nativo é reconhecido pelas tabelas do LibreChat', () => {
    // Se o LibreChat deixar de reconhecer um destes, a cobrança cairia no
    // defaultRate de US$ 6/M — e o portão passaria a bloquear o modelo.
    for (const modelo of DEFAULT_ENABLED_OPENAI_MODELS) {
      expect({
        id: modelo.id,
        reconhecido: getNativeModelRates(modelo.id, 'openAI') != null,
      }).toEqual({ id: modelo.id, reconhecido: true });
    }
  });

  test('os preços documentados batem com os que o LibreChat usa para cobrar', () => {
    // Esta é a verificação que pega uma mudança de preço numa atualização do
    // upstream: o catálogo é referência humana, mas precisa refletir a verdade.
    for (const modelo of DEFAULT_ENABLED_OPENAI_MODELS) {
      const reais = getNativeModelRates(modelo.id, 'openAI');
      expect({ id: modelo.id, ...reais }).toEqual({
        id: modelo.id,
        prompt: modelo.promptUsd,
        completion: modelo.completionUsd,
      });
    }
  });

  test('a categoria documentada confere com a derivada do preço nativo', () => {
    const { categorizeByRate } = require('./plans');

    for (const modelo of DEFAULT_ENABLED_OPENAI_MODELS) {
      const reais = getNativeModelRates(modelo.id, 'openAI');
      expect({ id: modelo.id, categoria: categorizeByRate(reais) }).toEqual({
        id: modelo.id,
        categoria: modelo.category,
      });
    }
  });

  test('o minPlan documentado confere com a autorização real', () => {
    const tokenConfig = Object.fromEntries(
      DEFAULT_ENABLED_OPENAI_MODELS.map((m) => [m.id, getNativeModelRates(m.id, 'openAI')]),
    );
    const habilitados = DEFAULT_ENABLED_OPENAI_MODELS.map((m) => m.id);

    for (const modelo of DEFAULT_ENABLED_OPENAI_MODELS) {
      const decisao = authorizeModel({
        modelId: modelo.id,
        plan: modelo.minPlan,
        tokenConfig,
        enabledModels: habilitados,
      });
      expect({ id: modelo.id, permitido: decisao.allowed }).toEqual({
        id: modelo.id,
        permitido: true,
      });
    }
  });

  test('modelo inexistente não recebe preço — falha fechada, sem defaultRate', () => {
    // getMultiplier devolveria 6 para qualquer coisa; aceitar isso seria
    // inventar preço. getValueKey é quem distingue desconhecido.
    expect(getNativeModelRates('modelo-que-nao-existe-xyz', 'openAI')).toBeNull();
  });

  test('há um modelo nativo utilizável no plano Free', () => {
    // Sem isso, quem só tem chave da OpenAI não conseguiria conversar.
    const tokenConfig = Object.fromEntries(
      DEFAULT_ENABLED_OPENAI_MODELS.map((m) => [m.id, getNativeModelRates(m.id, 'openAI')]),
    );
    const habilitados = DEFAULT_ENABLED_OPENAI_MODELS.map((m) => m.id);

    const noFree = DEFAULT_ENABLED_OPENAI_MODELS.filter(
      (m) =>
        authorizeModel({ modelId: m.id, plan: 'free', tokenConfig, enabledModels: habilitados })
          .allowed,
    );

    expect(noFree.length).toBeGreaterThan(0);
  });
});

describe('coerência — endpoint nativo da OpenAI no yaml', () => {
  const { DEFAULT_ENABLED_OPENAI_MODELS } = require('./catalog');

  test('todo modelo listado no yaml está habilitado no catálogo', () => {
    // Impede que a interface ofereça um modelo que o portão recusaria.
    const config = carregarConfig();
    const habilitados = DEFAULT_ENABLED_OPENAI_MODELS.map((m) => m.id);

    for (const modelo of config.endpoints.openAI.models) {
      expect({ modelo, habilitado: habilitados.includes(modelo) }).toEqual({
        modelo,
        habilitado: true,
      });
    }
  });

  test('o modelo de título é econômico — é uma chamada extra por conversa', () => {
    const config = carregarConfig();
    const titulo = DEFAULT_ENABLED_OPENAI_MODELS.find(
      (m) => m.id === config.endpoints.openAI.titleModel,
    );

    expect(titulo).toBeDefined();
    expect(titulo.category).toBe('economico');
  });

  test('o yaml não liga a busca automática de modelos da OpenAI', () => {
    // O catálogo da OpenAI tem modelos bem mais caros; buscá-lo os ofereceria
    // automaticamente, contra a regra de habilitação explícita.
    const config = carregarConfig();
    expect(Array.isArray(config.endpoints.openAI.models)).toBe(true);
  });
});
