const {
  CREDITS_PER_USD,
  getFxConfig,
  assertFxConfig,
  effectiveBrlPerUsd,
  brlToCredits,
  creditsToUsd,
  usdToCredits,
  creditsToBrlCost,
  buildPricingStamp,
} = require('./pricing');

/** Câmbio fixo usado nos testes, para não depender do ambiente. */
const FX = { brlPerUsd: 5.0, safetyMarginPct: 0, version: 1, source: 'test' };
const FX_WITH_MARGIN = { ...FX, safetyMarginPct: 10 };

describe('nexora/pricing — âncora de unidades', () => {
  test('1 USD equivale a 1.000.000 de créditos', () => {
    expect(CREDITS_PER_USD).toBe(1_000_000);
    expect(usdToCredits(1)).toBe(1_000_000);
    expect(creditsToUsd(1_000_000)).toBe(1);
  });

  test('reproduz a cadeia real do LibreChat: tokens x taxa = créditos', () => {
    // Um modelo a US$ 3,00 por milhão de tokens de prompt. É assim que
    // `processModelData` grava a taxa e como `getMultiplier` a devolve.
    const ratePerMillionUsd = 3.0;
    const tokens = 1000;

    // É exatamente a conta que `createTransaction` faz: tokens * taxa.
    const creditsCharged = tokens * ratePerMillionUsd;

    expect(creditsCharged).toBe(3000);
    // E 3000 micro-dólares são US$ 0,003 — confere com o preço anunciado.
    expect(creditsToUsd(creditsCharged)).toBeCloseTo(0.003, 10);
  });

  test('o comentário nativo "1000 créditos = $0,001" se confirma', () => {
    expect(creditsToUsd(1000)).toBeCloseTo(0.001, 12);
  });
});

describe('nexora/pricing — câmbio e margem de segurança', () => {
  test('sem margem, o câmbio efetivo é a cotação nominal', () => {
    expect(effectiveBrlPerUsd(FX)).toBe(5.0);
  });

  test('a margem encarece o dólar, não o barateia', () => {
    // Encarecer o dólar é o que torna a concessão conservadora.
    expect(effectiveBrlPerUsd(FX_WITH_MARGIN)).toBeCloseTo(5.5, 10);
    expect(effectiveBrlPerUsd(FX_WITH_MARGIN)).toBeGreaterThan(effectiveBrlPerUsd(FX));
  });

  test('a margem reduz os créditos concedidos pelo mesmo valor em reais', () => {
    const semMargem = brlToCredits(10, FX);
    const comMargem = brlToCredits(10, FX_WITH_MARGIN);

    expect(comMargem).toBeLessThan(semMargem);
    // R$10 a R$5/USD = US$2 = 2.000.000 créditos.
    expect(semMargem).toBe(2_000_000);
    // Com 10% de margem: R$10 / 5,5 = US$1,8181... -> 1.818.181 créditos.
    expect(comMargem).toBe(1_818_181);
  });
});

describe('nexora/pricing — orçamentos reais dos planos', () => {
  // Valores comerciais iniciais definidos para a plataforma.
  const planos = [
    { nome: 'Free', orcamentoBRL: 0.3 },
    { nome: 'Basic', orcamentoBRL: 5.0 },
    { nome: 'Plus', orcamentoBRL: 12.0 },
    { nome: 'Pro', orcamentoBRL: 22.0 },
  ];

  test.each(planos)(
    'plano $nome converte R$ $orcamentoBRL em créditos positivos e finitos',
    ({ orcamentoBRL }) => {
      const creditos = brlToCredits(orcamentoBRL, FX_WITH_MARGIN);
      expect(Number.isInteger(creditos)).toBe(true);
      expect(creditos).toBeGreaterThan(0);
      // O custo de volta em dólar nunca pode exceder o orçamento convertido.
      expect(creditsToUsd(creditos)).toBeLessThanOrEqual(orcamentoBRL / 5.5);
    },
  );

  test('planos mais caros concedem estritamente mais créditos', () => {
    const creditos = planos.map((p) => brlToCredits(p.orcamentoBRL, FX_WITH_MARGIN));
    for (let i = 1; i < creditos.length; i++) {
      expect(creditos[i]).toBeGreaterThan(creditos[i - 1]);
    }
  });

  test('o orçamento do Free rende poucos créditos — é experimentação, não plano', () => {
    const free = brlToCredits(0.3, FX_WITH_MARGIN);
    // R$0,30 / 5,5 = US$0,0545 -> ~54.545 créditos.
    expect(free).toBe(54_545);
    expect(creditsToUsd(free)).toBeLessThan(0.06);
  });
});

describe('nexora/pricing — arredondamento conservador', () => {
  test('conceder créditos arredonda para baixo', () => {
    // R$1 / 5 = US$0,2 = 200000 exatos; use um valor que gere fração.
    const creditos = brlToCredits(1 / 3, FX);
    expect(creditos).toBe(Math.floor((1 / 3 / 5) * CREDITS_PER_USD));
    // Jamais conceder acima do valor exato.
    expect(creditos).toBeLessThanOrEqual((1 / 3 / 5) * CREDITS_PER_USD);
  });

  test('cobrar arredonda para cima', () => {
    // Meio micro-dólar ainda custa um crédito inteiro.
    expect(usdToCredits(0.0000005)).toBe(1);
    expect(usdToCredits(0.0000011)).toBe(2);
  });

  test('as duas direções nunca favorecem o usuário contra a plataforma', () => {
    const brl = 7.77;
    const concedidos = brlToCredits(brl, FX_WITH_MARGIN);
    const usdEquivalente = creditsToUsd(concedidos);
    // Reconverter para créditos cobrando não pode gerar mais do que foi concedido + 1.
    expect(usdToCredits(usdEquivalente)).toBeLessThanOrEqual(concedidos + 1);
  });
});

describe('nexora/pricing — custo para o administrador', () => {
  test('converte créditos consumidos em custo em reais', () => {
    // 2.000.000 créditos = US$2 = R$10 a R$5/USD.
    expect(creditsToBrlCost(2_000_000, FX)).toBeCloseTo(10, 10);
  });

  test('o custo usa a cotação nominal, ignorando a margem de segurança', () => {
    // A margem é colchão na concessão, não custo incorrido. Se entrasse aqui,
    // a margem de contribuição do painel nunca fecharia.
    expect(creditsToBrlCost(1_000_000, FX_WITH_MARGIN)).toBeCloseTo(
      creditsToBrlCost(1_000_000, FX),
      10,
    );
  });
});

describe('nexora/pricing — falha fechada', () => {
  test.each([
    ['câmbio zero', { brlPerUsd: 0, safetyMarginPct: 0 }],
    ['câmbio negativo', { brlPerUsd: -5, safetyMarginPct: 0 }],
    ['câmbio NaN', { brlPerUsd: Number.NaN, subject: 0, safetyMarginPct: 0 }],
    ['câmbio infinito', { brlPerUsd: Number.POSITIVE_INFINITY, safetyMarginPct: 0 }],
    ['margem negativa', { brlPerUsd: 5, safetyMarginPct: -1 }],
  ])('rejeita %s em vez de liberar consumo', (_rotulo, fxInvalido) => {
    expect(() => assertFxConfig(fxInvalido)).toThrow();
    expect(() => brlToCredits(10, fxInvalido)).toThrow();
  });

  test('rejeita configuração cambial ausente', () => {
    expect(() => assertFxConfig(undefined)).toThrow(/ausente/);
    expect(() => assertFxConfig(null)).toThrow(/ausente/);
  });

  test('rejeita valores monetários inválidos', () => {
    expect(() => brlToCredits(-1, FX)).toThrow();
    expect(() => brlToCredits(Number.NaN, FX)).toThrow();
    expect(() => usdToCredits(-1)).toThrow();
    expect(() => creditsToUsd(Number.NaN)).toThrow();
  });
});

describe('nexora/pricing — leitura de ambiente', () => {
  test('usa os padrões quando o ambiente está vazio', () => {
    const fx = getFxConfig({});
    expect(fx.brlPerUsd).toBe(5.4);
    expect(fx.safetyMarginPct).toBe(8);
    expect(fx.source).toBe('default');
  });

  test('respeita as variáveis do administrador', () => {
    const fx = getFxConfig({
      NEXORA_BRL_PER_USD: '6.1',
      NEXORA_FX_SAFETY_MARGIN_PCT: '12',
    });
    expect(fx.brlPerUsd).toBe(6.1);
    expect(fx.safetyMarginPct).toBe(12);
    expect(fx.source).toBe('env');
  });

  test('ignora valores não numéricos e cai no padrão seguro', () => {
    const fx = getFxConfig({ NEXORA_BRL_PER_USD: 'abc' });
    expect(fx.brlPerUsd).toBe(5.4);
  });

  test('a configuração lida do ambiente é sempre válida', () => {
    expect(() => assertFxConfig(getFxConfig({}))).not.toThrow();
  });
});

describe('nexora/pricing — carimbo de auditoria', () => {
  test('grava tudo que é necessário para reinterpretar um valor histórico', () => {
    const stamp = buildPricingStamp(FX_WITH_MARGIN);
    expect(stamp).toMatchObject({
      pricingVersion: expect.any(Number),
      brlPerUsd: 5.0,
      fxSafetyMarginPct: 10,
      creditsPerUsd: 1_000_000,
    });
    expect(stamp.effectiveBrlPerUsd).toBeCloseTo(5.5, 10);
    expect(() => new Date(stamp.stampedAt).toISOString()).not.toThrow();
  });
});
