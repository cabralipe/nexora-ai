const {
  DENIAL_REASONS,
  toEnabledSet,
  authorizeModel,
  listAuthorizedModels,
} = require('./authorization');
const { CATEGORIES } = require('./plans');

/**
 * Catálogo de preços no mesmo formato que `processModelData` grava a partir da
 * resposta real do OpenRouter: taxas em USD por milhão de tokens.
 */
const TOKEN_CONFIG = {
  'barato/modelo-economico': { prompt: 0.1, completion: 0.4 },
  'medio/modelo-avancado': { prompt: 1.0, completion: 3.0 },
  'caro/modelo-avancado-plus': { prompt: 3.0, completion: 9.0 },
  'premium/modelo-caro': { prompt: 10.0, completion: 30.0 },
  'sem-preco/modelo': { context: 8000 },
};

const TODOS = Object.keys(TOKEN_CONFIG);

const base = (overrides = {}) => ({
  tokenConfig: TOKEN_CONFIG,
  enabledModels: TODOS,
  ...overrides,
});

describe('nexora/authorization — habilitação explícita pelo administrador', () => {
  test('nega modelo que existe no catálogo mas não foi habilitado', () => {
    // O catálogo do OpenRouter traz centenas de modelos. Estar lá não basta.
    const result = authorizeModel(
      base({ modelId: 'premium/modelo-caro', plan: 'pro', enabledModels: [] }),
    );
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe(DENIAL_REASONS.NOT_ENABLED);
  });

  test('nega quando a lista de habilitados está ausente', () => {
    const result = authorizeModel({
      modelId: 'barato/modelo-economico',
      plan: 'pro',
      tokenConfig: TOKEN_CONFIG,
      enabledModels: undefined,
    });
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe(DENIAL_REASONS.NOT_ENABLED);
  });

  test('o plano Pro, sem teto de preço, ainda exige habilitação', () => {
    const semHabilitar = authorizeModel(
      base({ modelId: 'premium/modelo-caro', plan: 'pro', enabledModels: ['outro/modelo'] }),
    );
    expect(semHabilitar.allowed).toBe(false);

    const habilitado = authorizeModel(
      base({ modelId: 'premium/modelo-caro', plan: 'pro', enabledModels: ['premium/modelo-caro'] }),
    );
    expect(habilitado.allowed).toBe(true);
  });
});

describe('nexora/authorization — preço desconhecido bloqueia', () => {
  test('nega modelo habilitado cujo preço não veio do provedor', () => {
    const result = authorizeModel(base({ modelId: 'sem-preco/modelo', plan: 'pro' }));
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe(DENIAL_REASONS.UNKNOWN_PRICE);
  });

  test('nega quando o tokenConfig inteiro está indisponível', () => {
    // Cenário real: a busca de modelos no OpenRouter falhou. Sem preço não há
    // cobrança correta, então não há oferta.
    const result = authorizeModel({
      modelId: 'barato/modelo-economico',
      plan: 'pro',
      tokenConfig: undefined,
      enabledModels: TODOS,
    });
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe(DENIAL_REASONS.UNKNOWN_PRICE);
  });

  test('nega modelo ausente do catálogo de preços', () => {
    const result = authorizeModel(
      base({ modelId: 'inexistente/modelo', plan: 'pro', enabledModels: ['inexistente/modelo'] }),
    );
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe(DENIAL_REASONS.UNKNOWN_PRICE);
  });
});

describe('nexora/authorization — categorias por plano', () => {
  test('Free acessa apenas modelos econômicos', () => {
    const economico = authorizeModel(base({ modelId: 'barato/modelo-economico', plan: 'free' }));
    expect(economico.allowed).toBe(true);
    expect(economico.category).toBe(CATEGORIES.ECONOMICO);

    const avancado = authorizeModel(base({ modelId: 'medio/modelo-avancado', plan: 'free' }));
    expect(avancado.allowed).toBe(false);
    expect(avancado.reason).toBe(DENIAL_REASONS.CATEGORY_BLOCKED);
  });

  test('Free nunca alcança modelos premium', () => {
    const result = authorizeModel(base({ modelId: 'premium/modelo-caro', plan: 'free' }));
    expect(result.allowed).toBe(false);
  });

  test('nenhum plano pago exceto Pro acessa premium', () => {
    for (const plano of ['basic', 'plus']) {
      const result = authorizeModel(base({ modelId: 'premium/modelo-caro', plan: plano }));
      expect(result.allowed).toBe(false);
      expect(result.reason).toBe(DENIAL_REASONS.CATEGORY_BLOCKED);
    }
  });

  test('Pro acessa premium', () => {
    const result = authorizeModel(base({ modelId: 'premium/modelo-caro', plan: 'pro' }));
    expect(result.allowed).toBe(true);
    expect(result.category).toBe(CATEGORIES.PREMIUM);
  });
});

describe('nexora/authorization — teto de preço diferencia Basic de Plus', () => {
  test('Basic alcança avançados baratos', () => {
    const result = authorizeModel(base({ modelId: 'medio/modelo-avancado', plan: 'basic' }));
    expect(result.allowed).toBe(true);
  });

  test('Basic não alcança avançados caros, mas Plus sim', () => {
    const basic = authorizeModel(base({ modelId: 'caro/modelo-avancado-plus', plan: 'basic' }));
    expect(basic.allowed).toBe(false);
    expect(basic.reason).toBe(DENIAL_REASONS.RATE_ABOVE_CAP);

    const plus = authorizeModel(base({ modelId: 'caro/modelo-avancado-plus', plan: 'plus' }));
    expect(plus.allowed).toBe(true);
  });
});

describe('nexora/authorization — plano inválido nega', () => {
  test('plano desconhecido cai no plano mínimo, não no máximo', () => {
    // Um usuário com plano corrompido não pode herdar acesso premium.
    const premium = authorizeModel(
      base({ modelId: 'premium/modelo-caro', plan: 'plano-que-nao-existe' }),
    );
    expect(premium.allowed).toBe(false);

    const economico = authorizeModel(
      base({ modelId: 'barato/modelo-economico', plan: 'plano-que-nao-existe' }),
    );
    expect(economico.allowed).toBe(true);
    expect(economico.planId).toBe('free');
  });

  test('objeto de plano malformado nega em vez de liberar', () => {
    const result = authorizeModel(
      base({ modelId: 'barato/modelo-economico', plan: { id: 'hack', categories: [] } }),
    );
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe(DENIAL_REASONS.INVALID_PLAN);
  });

  test('plano forjado com teto infinito não contorna a habilitação', () => {
    const result = authorizeModel({
      modelId: 'premium/modelo-caro',
      plan: {
        id: 'forjado',
        priceBRL: 0,
        apiBudgetBRL: 0,
        categories: ['premium'],
        maxModelRateUsdPerMillion: Number.POSITIVE_INFINITY,
        limits: { maxOutputTokens: 1, maxContextTokens: 1, requestsPerMinute: 1 },
      },
      tokenConfig: TOKEN_CONFIG,
      enabledModels: [],
    });
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe(DENIAL_REASONS.NOT_ENABLED);
  });
});

describe('nexora/authorization — entradas hostis', () => {
  test.each([
    ['vazio', ''],
    ['espaços', '   '],
    ['nulo', null],
    ['indefinido', undefined],
    ['número', 42],
    ['objeto', {}],
  ])('nega modelId %s', (_rotulo, modelId) => {
    const result = authorizeModel(base({ modelId, plan: 'pro' }));
    expect(result.allowed).toBe(false);
  });

  test('não confunde modelo parecido com modelo habilitado', () => {
    // Comparação é exata; prefixo não libera.
    const result = authorizeModel(
      base({
        modelId: 'barato/modelo-economico-v2',
        plan: 'pro',
        enabledModels: ['barato/modelo-economico'],
      }),
    );
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe(DENIAL_REASONS.NOT_ENABLED);
  });

  test('toda negação traz motivo e mensagem em português', () => {
    const result = authorizeModel(base({ modelId: 'premium/modelo-caro', plan: 'free' }));
    expect(result.allowed).toBe(false);
    expect(typeof result.reason).toBe('string');
    expect(typeof result.message).toBe('string');
    expect(result.message.length).toBeGreaterThan(0);
  });
});

describe('nexora/authorization — normalização da lista de habilitados', () => {
  test('aceita Set, array e mapa de objeto', () => {
    expect(toEnabledSet(new Set(['a']))).toEqual(new Set(['a']));
    expect(toEnabledSet(['a', 'b'])).toEqual(new Set(['a', 'b']));
    expect(toEnabledSet({ a: true, b: false })).toEqual(new Set(['a']));
  });

  test('entradas inválidas viram conjunto vazio, que nega tudo', () => {
    expect(toEnabledSet(null)).toEqual(new Set());
    expect(toEnabledSet(undefined)).toEqual(new Set());
    expect(toEnabledSet('texto')).toEqual(new Set());
  });

  test('no mapa de objeto, apenas `true` habilita', () => {
    expect(toEnabledSet({ a: 1, b: 'sim', c: true })).toEqual(new Set(['c']));
  });
});

describe('nexora/authorization — listagem coerente com a autorização', () => {
  test('a lista do Free contém só o que o Free pode usar', () => {
    const lista = listAuthorizedModels(base({ plan: 'free' }));
    expect(lista.map((m) => m.id)).toEqual(['barato/modelo-economico']);
  });

  test('a lista cresce conforme o plano', () => {
    const tamanhos = ['free', 'basic', 'plus', 'pro'].map(
      (plan) => listAuthorizedModels(base({ plan })).length,
    );
    expect(tamanhos).toEqual([1, 2, 3, 4]);
  });

  test('a lista vem ordenada do mais barato para o mais caro', () => {
    const lista = listAuthorizedModels(base({ plan: 'pro' }));
    const taxas = lista.map((m) => m.rate);
    expect(taxas).toEqual([...taxas].sort((a, b) => a - b));
  });

  test('nunca lista um modelo que a autorização negaria', () => {
    // Invariante central: a interface jamais mostra o que o servidor recusa.
    for (const plan of ['free', 'basic', 'plus', 'pro']) {
      for (const { id } of listAuthorizedModels(base({ plan }))) {
        expect(authorizeModel(base({ modelId: id, plan })).allowed).toBe(true);
      }
    }
  });

  test('modelo sem preço nunca entra na lista de nenhum plano', () => {
    for (const plan of ['free', 'basic', 'plus', 'pro']) {
      const ids = listAuthorizedModels(base({ plan })).map((m) => m.id);
      expect(ids).not.toContain('sem-preco/modelo');
    }
  });
});
