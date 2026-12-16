const {
  CATEGORIES,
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
} = require('./plans');

const FX = { brlPerUsd: 5.4, safetyMarginPct: 8 };

describe('nexora/plans — integridade do catálogo padrão', () => {
  test('todos os planos padrão são válidos', () => {
    for (const plan of Object.values(DEFAULT_PLANS)) {
      expect(() => assertPlan(plan)).not.toThrow();
    }
  });

  test('a ordem canônica cobre exatamente os planos existentes', () => {
    expect([...PLAN_ORDER].sort()).toEqual(Object.keys(DEFAULT_PLANS).sort());
  });

  test('o plano padrão é o gratuito', () => {
    expect(DEFAULT_PLAN_ID).toBe('free');
    expect(DEFAULT_PLANS[DEFAULT_PLAN_ID].priceBRL).toBe(0);
  });

  test('os valores comerciais acordados estão corretos', () => {
    expect(DEFAULT_PLANS.free).toMatchObject({ priceBRL: 0, apiBudgetBRL: 0.3 });
    expect(DEFAULT_PLANS.basic).toMatchObject({ priceBRL: 19.9, apiBudgetBRL: 5.0 });
    expect(DEFAULT_PLANS.plus).toMatchObject({ priceBRL: 39.9, apiBudgetBRL: 12.0 });
    expect(DEFAULT_PLANS.pro).toMatchObject({ priceBRL: 69.9, apiBudgetBRL: 22.0 });
  });

  test('mensalidade e orçamento crescem junto com o plano', () => {
    const precos = PLAN_ORDER.map((id) => DEFAULT_PLANS[id].priceBRL);
    const orcamentos = PLAN_ORDER.map((id) => DEFAULT_PLANS[id].apiBudgetBRL);
    expect(precos).toEqual([...precos].sort((a, b) => a - b));
    expect(orcamentos).toEqual([...orcamentos].sort((a, b) => a - b));
  });

  test('os limites crescem junto com o plano', () => {
    const chaves = ['maxOutputTokens', 'maxContextTokens', 'requestsPerMinute'];
    for (const chave of chaves) {
      const valores = PLAN_ORDER.map((id) => DEFAULT_PLANS[id].limits[chave]);
      expect(valores).toEqual([...valores].sort((a, b) => a - b));
    }
  });

  test('apenas o Pro libera premium', () => {
    const comPremium = PLAN_ORDER.filter((id) =>
      DEFAULT_PLANS[id].categories.includes(CATEGORIES.PREMIUM),
    );
    expect(comPremium).toEqual(['pro']);
  });

  test('somente o Free concede créditos uma única vez', () => {
    expect(DEFAULT_PLANS.free.oneTimeGrant).toBe(true);
    for (const id of ['basic', 'plus', 'pro']) {
      expect(DEFAULT_PLANS[id].oneTimeGrant).toBe(false);
    }
  });

  test('o Free não permite upload de arquivos', () => {
    expect(DEFAULT_PLANS.free.limits.fileUploadsPerCycle).toBe(0);
  });
});

describe('nexora/plans — margem de contribuição', () => {
  test('todo plano pago tem margem positiva', () => {
    for (const id of ['basic', 'plus', 'pro']) {
      expect(planContributionMarginBRL(DEFAULT_PLANS[id])).toBeGreaterThan(0);
    }
  });

  test('as margens batem com os valores acordados', () => {
    expect(planContributionMarginBRL(DEFAULT_PLANS.basic)).toBeCloseTo(14.9, 10);
    expect(planContributionMarginBRL(DEFAULT_PLANS.plus)).toBeCloseTo(27.9, 10);
    expect(planContributionMarginBRL(DEFAULT_PLANS.pro)).toBeCloseTo(47.9, 10);
  });

  test('o Free tem margem negativa — é custo de aquisição, e isso é aceito', () => {
    expect(planContributionMarginBRL(DEFAULT_PLANS.free)).toBeLessThan(0);
  });

  test('rejeita plano pago cujo orçamento de API supera a mensalidade', () => {
    const queimaCaixa = {
      ...DEFAULT_PLANS.basic,
      priceBRL: 10,
      apiBudgetBRL: 15,
    };
    expect(() => assertPlan(queimaCaixa)).toThrow(/margem negativa/);
  });

  test('rejeita plano pago com orçamento igual à mensalidade', () => {
    expect(() => assertPlan({ ...DEFAULT_PLANS.basic, priceBRL: 20, apiBudgetBRL: 20 })).toThrow(
      /margem negativa/,
    );
  });
});

describe('nexora/plans — categorização pelo preço real', () => {
  test.each([
    [0, CATEGORIES.ECONOMICO],
    [0.4, CATEGORIES.ECONOMICO],
    [1.0, CATEGORIES.ECONOMICO],
    [1.01, CATEGORIES.AVANCADO],
    [3.0, CATEGORIES.AVANCADO],
    [10.0, CATEGORIES.AVANCADO],
    [10.01, CATEGORIES.PREMIUM],
    [75.0, CATEGORIES.PREMIUM],
  ])('taxa de saída %s USD/M classifica como %s', (completion, esperado) => {
    expect(categorizeByRate({ completion })).toBe(esperado);
  });

  test('usa a taxa de entrada quando a de saída falta', () => {
    expect(categorizeByRate({ prompt: 0.5 })).toBe(CATEGORIES.ECONOMICO);
    expect(categorizeByRate({ prompt: 20 })).toBe(CATEGORIES.PREMIUM);
  });

  test('a taxa de saída prevalece sobre a de entrada', () => {
    // Entrada barata com saída cara é um modelo caro.
    expect(categorizeByRate({ prompt: 0.1, completion: 30 })).toBe(CATEGORIES.PREMIUM);
  });

  test('preço ausente ou inválido não gera categoria', () => {
    expect(categorizeByRate({})).toBeNull();
    expect(categorizeByRate({ context: 8000 })).toBeNull();
    expect(categorizeByRate({ completion: -1 })).toBeNull();
    expect(categorizeByRate(null)).toBeNull();
    expect(categorizeByRate(undefined)).toBeNull();
    expect(categorizeByRate('texto')).toBeNull();
  });

  test('taxa efetiva acompanha a categorização', () => {
    expect(effectiveRate({ completion: 3, prompt: 1 })).toBe(3);
    expect(effectiveRate({ prompt: 1 })).toBe(1);
    expect(effectiveRate({})).toBeNull();
  });

  test('modelo gratuito do catálogo é econômico, não "sem preço"', () => {
    // O OpenRouter lista modelos a custo zero; eles são válidos e cobráveis.
    expect(categorizeByRate({ prompt: 0, completion: 0 })).toBe(CATEGORIES.ECONOMICO);
    expect(effectiveRate({ prompt: 0, completion: 0 })).toBe(0);
  });
});

describe('nexora/plans — resolução de plano', () => {
  test('resolve pelo id', () => {
    expect(getPlan('pro').id).toBe('pro');
  });

  test('id desconhecido cai no plano mínimo', () => {
    expect(getPlan('inexistente').id).toBe('free');
    expect(getPlan(undefined).id).toBe('free');
    expect(getPlan(null).id).toBe('free');
  });

  test('comparação de planos segue a ordem comercial', () => {
    expect(comparePlans('free', 'pro')).toBeLessThan(0);
    expect(comparePlans('pro', 'basic')).toBeGreaterThan(0);
    expect(comparePlans('plus', 'plus')).toBe(0);
  });
});

describe('nexora/plans — validação defensiva', () => {
  test.each([
    ['sem id', { priceBRL: 0, apiBudgetBRL: 0, categories: ['economico'] }],
    ['mensalidade negativa', { ...DEFAULT_PLANS.basic, priceBRL: -1 }],
    ['orçamento negativo', { ...DEFAULT_PLANS.basic, apiBudgetBRL: -1 }],
    ['sem categorias', { ...DEFAULT_PLANS.basic, categories: [] }],
    ['categoria inexistente', { ...DEFAULT_PLANS.basic, categories: ['ouro'] }],
    ['teto negativo', { ...DEFAULT_PLANS.basic, maxModelRateUsdPerMillion: -5 }],
    ['teto NaN', { ...DEFAULT_PLANS.basic, maxModelRateUsdPerMillion: Number.NaN }],
    ['sem limites', { ...DEFAULT_PLANS.basic, limits: undefined }],
    [
      'limite zerado',
      { ...DEFAULT_PLANS.basic, limits: { ...DEFAULT_PLANS.basic.limits, maxOutputTokens: 0 } },
    ],
  ])('rejeita plano %s', (_rotulo, plano) => {
    expect(() => assertPlan(plano)).toThrow();
  });

  test('rejeita plano ausente', () => {
    expect(() => assertPlan(null)).toThrow();
    expect(() => assertPlan(undefined)).toThrow();
  });
});

describe('nexora/plans — créditos por ciclo', () => {
  test('cada plano converte seu orçamento em créditos inteiros', () => {
    for (const id of PLAN_ORDER) {
      const creditos = planCycleCredits(DEFAULT_PLANS[id], FX);
      expect(Number.isInteger(creditos)).toBe(true);
      expect(creditos).toBeGreaterThan(0);
    }
  });

  test('créditos crescem junto com o plano', () => {
    const creditos = PLAN_ORDER.map((id) => planCycleCredits(DEFAULT_PLANS[id], FX));
    expect(creditos).toEqual([...creditos].sort((a, b) => a - b));
  });

  test('câmbio inválido impede a concessão', () => {
    expect(() =>
      planCycleCredits(DEFAULT_PLANS.basic, { brlPerUsd: 0, safetyMarginPct: 0 }),
    ).toThrow();
  });
});
