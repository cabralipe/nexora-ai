const mockHandleError = jest.fn();

jest.mock('@librechat/api', () => ({
  handleError: (...args) => mockHandleError(...args),
}));

jest.mock('@librechat/data-schemas', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const {
  createNexoraEnforcePlan,
  resolveRequestedModel,
  resolveRequestedEndpoint,
} = require('./nexoraEnforcePlan');

/** Preços no mesmo formato que `processModelData` produz. */
const TOKEN_CONFIG = {
  'barato/economico': { prompt: 0.03, completion: 0.3 },
  'medio/avancado': { prompt: 0.4, completion: 1.6 },
  'alto/avancado-caro': { prompt: 1.0, completion: 5.0 },
  'topo/premium': { prompt: 3.0, completion: 15.0 },
};
const HABILITADOS = Object.keys(TOKEN_CONFIG);

function buildReq({ model, planId, viaEndpointOption = true } = {}) {
  const body = {};
  if (viaEndpointOption) {
    body.endpointOption = { model_parameters: { model } };
  } else {
    body.model = model;
  }
  return { body, user: { id: 'user-1', nexoraPlanId: planId } };
}

function buildMiddleware(overrides = {}) {
  return createNexoraEnforcePlan({
    // Imita `resolveModelRates`: devolve o preço de UM modelo, ou null quando
    // não souber — que é o contrato que obriga o chamador a negar.
    getRates: async ({ modelId }) => TOKEN_CONFIG[modelId] ?? null,
    getEnabledModels: async () => HABILITADOS,
    ...overrides,
  });
}

beforeEach(() => {
  mockHandleError.mockClear();
});

describe('nexoraEnforcePlan — libera o que o plano cobre', () => {
  test('Free usa modelo econômico', async () => {
    const next = jest.fn();
    const req = buildReq({ model: 'barato/economico', planId: 'free' });

    await buildMiddleware()(req, {}, next);

    expect(next).toHaveBeenCalled();
    expect(mockHandleError).not.toHaveBeenCalled();
  });

  test('Pro usa modelo premium', async () => {
    const next = jest.fn();
    await buildMiddleware()(buildReq({ model: 'topo/premium', planId: 'pro' }), {}, next);
    expect(next).toHaveBeenCalled();
  });

  test('anexa a decisão em req.nexora para as etapas seguintes', async () => {
    const next = jest.fn();
    const req = buildReq({ model: 'medio/avancado', planId: 'basic' });

    await buildMiddleware()(req, {}, next);

    expect(req.nexora).toMatchObject({
      planId: 'basic',
      modelId: 'medio/avancado',
      category: 'avancado',
      rateUsdPerMillion: 1.6,
    });
  });
});

describe('nexoraEnforcePlan — bloqueia o que o plano não cobre', () => {
  test('Free não alcança modelo avançado', async () => {
    const next = jest.fn();
    await buildMiddleware()(buildReq({ model: 'medio/avancado', planId: 'free' }), {}, next);

    expect(next).not.toHaveBeenCalled();
    expect(mockHandleError).toHaveBeenCalledTimes(1);
    expect(mockHandleError.mock.calls[0][1].text).toMatch(/não está incluído no seu plano/i);
  });

  test('Free não alcança modelo premium', async () => {
    const next = jest.fn();
    await buildMiddleware()(buildReq({ model: 'topo/premium', planId: 'free' }), {}, next);
    expect(next).not.toHaveBeenCalled();
  });

  test('Basic não alcança avançado acima do seu teto', async () => {
    const next = jest.fn();
    await buildMiddleware()(buildReq({ model: 'alto/avancado-caro', planId: 'basic' }), {}, next);
    expect(next).not.toHaveBeenCalled();
    expect(mockHandleError).toHaveBeenCalled();
  });

  test('Plus alcança o mesmo modelo que o Basic não alcança', async () => {
    const next = jest.fn();
    await buildMiddleware()(buildReq({ model: 'alto/avancado-caro', planId: 'plus' }), {}, next);
    expect(next).toHaveBeenCalled();
  });

  test('nenhum plano usa modelo não habilitado pelo administrador', async () => {
    const next = jest.fn();
    await buildMiddleware({ getEnabledModels: async () => [] })(
      buildReq({ model: 'barato/economico', planId: 'pro' }),
      {},
      next,
    );
    expect(next).not.toHaveBeenCalled();
  });
});

describe('nexoraEnforcePlan — tentativas de contornar pelo cliente', () => {
  test('modelo enviado cru no corpo também é validado', async () => {
    // Cenário de abuso: cliente monta a requisição à mão com um modelo caro.
    const next = jest.fn();
    await buildMiddleware()(
      buildReq({ model: 'topo/premium', planId: 'free', viaEndpointOption: false }),
      {},
      next,
    );
    expect(next).not.toHaveBeenCalled();
    expect(mockHandleError).toHaveBeenCalled();
  });

  test('o valor do endpointOption prevalece sobre o corpo bruto', async () => {
    // Um modelSpec pode trocar o modelo depois do corpo; vale o que será enviado.
    const req = {
      body: {
        model: 'barato/economico',
        endpointOption: { model_parameters: { model: 'topo/premium' } },
      },
      user: { id: 'u', nexoraPlanId: 'free' },
    };
    expect(resolveRequestedModel(req)).toBe('topo/premium');

    const next = jest.fn();
    await buildMiddleware()(req, {}, next);
    expect(next).not.toHaveBeenCalled();
  });

  test('usuário sem plano é tratado como Free, não como Pro', async () => {
    const next = jest.fn();
    const req = { body: { model: 'topo/premium' }, user: { id: 'u' } };

    await buildMiddleware()(req, {}, next);

    expect(next).not.toHaveBeenCalled();
  });

  test('plano forjado no documento do usuário não libera premium', async () => {
    const next = jest.fn();
    await buildMiddleware()(
      buildReq({ model: 'topo/premium', planId: 'plano-inventado' }),
      {},
      next,
    );
    expect(next).not.toHaveBeenCalled();
  });

  test('requisição sem modelo segue a cadeia em vez de ser bloqueada', async () => {
    // Ausência de `model` é estado NORMAL, não ataque: POST /resume não repete
    // o modelo, e agentes salvos resolvem o seu adiante, em initializeClient.
    // Bloquear aqui quebrou 14 testes do LibreChat (chat.contentFilter e
    // chat.resumeContext), que é como esta lacuna foi descoberta.
    //
    // Consequência registrada em TODO.md: um agente salvo configurado com
    // modelo acima do plano não é barrado NESTE ponto. O saldo continua
    // protegido pelo checkBalance nativo em qualquer caminho.
    const next = jest.fn();
    await buildMiddleware()({ body: {}, user: { id: 'u' } }, {}, next);

    expect(next).toHaveBeenCalled();
    expect(mockHandleError).not.toHaveBeenCalled();
  });

  test('modelo vazio ou só espaços também segue, sem quebrar', async () => {
    for (const vazio of ['', '   ']) {
      const next = jest.fn();
      mockHandleError.mockClear();
      await buildMiddleware()({ body: { model: vazio }, user: { id: 'u' } }, {}, next);
      expect(next).toHaveBeenCalled();
    }
  });
});

describe('nexoraEnforcePlan — falha fechada', () => {
  test('preço indisponível bloqueia a chamada', async () => {
    const next = jest.fn();
    await buildMiddleware({ getRates: async () => null })(
      buildReq({ model: 'barato/economico', planId: 'pro' }),
      {},
      next,
    );

    expect(next).not.toHaveBeenCalled();
    expect(mockHandleError.mock.calls[0][1].text).toMatch(/bloqueada por segurança/i);
  });

  test('preço sem valores numéricos bloqueia a chamada', async () => {
    // Cenário real: o provedor devolveu o modelo, mas sem preço utilizável.
    const next = jest.fn();
    await buildMiddleware({ getRates: async () => ({ context: 8000 }) })(
      buildReq({ model: 'barato/economico', planId: 'pro' }),
      {},
      next,
    );
    expect(next).not.toHaveBeenCalled();
  });

  test('erro ao buscar preços bloqueia em vez de liberar', async () => {
    const next = jest.fn();
    await buildMiddleware({
      getRates: async () => {
        throw new Error('provedor fora do ar');
      },
    })(buildReq({ model: 'barato/economico', planId: 'pro' }), {}, next);

    expect(next).not.toHaveBeenCalled();
    expect(mockHandleError).toHaveBeenCalled();
  });

  test('erro ao ler o catálogo habilitado bloqueia', async () => {
    const next = jest.fn();
    await buildMiddleware({
      getEnabledModels: async () => {
        throw new Error('banco indisponível');
      },
    })(buildReq({ model: 'barato/economico', planId: 'pro' }), {}, next);

    expect(next).not.toHaveBeenCalled();
  });

  test('modelo sem preço na tabela é bloqueado mesmo estando habilitado', async () => {
    const next = jest.fn();
    await buildMiddleware({
      getEnabledModels: async () => ['fantasma/modelo'],
    })(buildReq({ model: 'fantasma/modelo', planId: 'pro' }), {}, next);

    expect(next).not.toHaveBeenCalled();
  });
});

describe('nexoraEnforcePlan — endpoints nativos convivendo com o gateway', () => {
  /**
   * O mesmo modelo tem identificador diferente em cada regime: no gateway é
   * 'openai/gpt-4o-mini', no endpoint nativo é 'gpt-4o-mini'. O preço precisa
   * ser resolvido pelo regime do endpoint que vai servir a requisição.
   */
  const PRECOS_POR_ENDPOINT = {
    OpenRouter: { 'openai/gpt-4o-mini': { prompt: 0.15, completion: 0.6 } },
    openAI: { 'gpt-4o-mini': { prompt: 0.15, completion: 0.6 } },
  };

  const middlewareComEndpoints = createNexoraEnforcePlan({
    getRates: async ({ modelId, endpoint }) => PRECOS_POR_ENDPOINT[endpoint]?.[modelId] ?? null,
    getEnabledModels: async () => ['openai/gpt-4o-mini', 'gpt-4o-mini'],
  });

  test('lê o endpoint do endpointOption', () => {
    expect(resolveRequestedEndpoint({ body: { endpointOption: { endpoint: 'openAI' } } })).toBe(
      'openAI',
    );
  });

  test('cai no corpo bruto e depois nos parâmetros da rota', () => {
    expect(resolveRequestedEndpoint({ body: { endpoint: 'openAI' } })).toBe('openAI');
    expect(resolveRequestedEndpoint({ body: {}, params: { endpoint: 'openAI' } })).toBe('openAI');
    expect(resolveRequestedEndpoint({ body: {} })).toBeUndefined();
  });

  test('modelo nativo da OpenAI é autorizado no plano Free', async () => {
    const next = jest.fn();
    const req = {
      body: { endpointOption: { endpoint: 'openAI', model_parameters: { model: 'gpt-4o-mini' } } },
      user: { id: 'u' },
    };

    await middlewareComEndpoints(req, {}, next);

    expect(next).toHaveBeenCalled();
    expect(req.nexora).toMatchObject({ modelId: 'gpt-4o-mini', category: 'economico' });
  });

  test('o mesmo modelo pelo gateway também é autorizado, com o ID prefixado', async () => {
    const next = jest.fn();
    const req = {
      body: {
        endpointOption: {
          endpoint: 'OpenRouter',
          model_parameters: { model: 'openai/gpt-4o-mini' },
        },
      },
      user: { id: 'u' },
    };

    await middlewareComEndpoints(req, {}, next);
    expect(next).toHaveBeenCalled();
  });

  test('o ID do gateway NÃO é aceito no endpoint nativo', async () => {
    // Trocar de endpoint sem trocar o identificador tem de falhar fechado, em
    // vez de resolver um preço de outro regime.
    const next = jest.fn();
    await middlewareComEndpoints(
      {
        body: {
          endpointOption: { endpoint: 'openAI', model_parameters: { model: 'openai/gpt-4o-mini' } },
        },
        user: { id: 'u' },
      },
      {},
      next,
    );

    expect(next).not.toHaveBeenCalled();
    expect(mockHandleError).toHaveBeenCalled();
  });

  test('endpoint desconhecido bloqueia por preço não confirmado', async () => {
    const next = jest.fn();
    await middlewareComEndpoints(
      {
        body: {
          endpointOption: {
            endpoint: 'provedor-pirata',
            model_parameters: { model: 'gpt-4o-mini' },
          },
        },
        user: { id: 'u' },
      },
      {},
      next,
    );

    expect(next).not.toHaveBeenCalled();
  });
});
