const mockHandleError = jest.fn();

jest.mock('@librechat/api', () => ({
  handleError: (...args) => mockHandleError(...args),
}));

jest.mock('@librechat/data-schemas', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const { createNexoraEnforcePlan, resolveRequestedModel } = require('./nexoraEnforcePlan');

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
    getTokenConfig: async () => TOKEN_CONFIG,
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

  test('requisição sem modelo é bloqueada', async () => {
    const next = jest.fn();
    await buildMiddleware()({ body: {}, user: { id: 'u' } }, {}, next);
    expect(next).not.toHaveBeenCalled();
    expect(mockHandleError).toHaveBeenCalled();
  });
});

describe('nexoraEnforcePlan — falha fechada', () => {
  test('tabela de preços indisponível bloqueia a chamada', async () => {
    const next = jest.fn();
    await buildMiddleware({ getTokenConfig: async () => null })(
      buildReq({ model: 'barato/economico', planId: 'pro' }),
      {},
      next,
    );

    expect(next).not.toHaveBeenCalled();
    expect(mockHandleError.mock.calls[0][1].text).toMatch(/bloqueada por segurança/i);
  });

  test('tabela de preços vazia bloqueia a chamada', async () => {
    const next = jest.fn();
    await buildMiddleware({ getTokenConfig: async () => ({}) })(
      buildReq({ model: 'barato/economico', planId: 'pro' }),
      {},
      next,
    );
    expect(next).not.toHaveBeenCalled();
  });

  test('erro ao buscar preços bloqueia em vez de liberar', async () => {
    const next = jest.fn();
    await buildMiddleware({
      getTokenConfig: async () => {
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
