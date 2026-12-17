# Nexora AI — O que está pronto e o que falta

Documento de estado real do projeto. Nada aqui é aspiracional: o que está
marcado como pronto foi executado e verificado; o que não foi, está listado
como pendência com o motivo.

Última atualização: 2026-12-17.

---

## Pronto e verificado

### Base
- [x] LibreChat fixado na tag **v0.8.9** (commit `d4e85d220`), licença MIT
      preservada, repositório original registrado como `upstream`.
- [x] Dependências instaladas; pacotes `data-provider`, `data-schemas` e `api`
      compilados com sucesso.

### Configuração
- [x] `librechat.yaml` com OpenRouter como gateway, **validado contra o schema
      real do LibreChat v0.8.9** (`configSchema.strict()`).
- [x] Controle nativo de saldo ligado, com reserva pré-chamada e TTL de 30 min.
- [x] `.env.example` com a seção comercial; cadastro público desligado.
- [x] Scripts de configuração para Windows, Linux e macOS, **executados**:
      geram os 5 segredos nos tamanhos corretos e são idempotentes.

### Precificação
- [x] Cadeia de custo **provada com dados reais**: o `processModelData` do
      próprio LibreChat, rodando sobre a resposta real da API do OpenRouter
      (473 modelos), produz as taxas esperadas.
- [x] Conversão BRL → USD → créditos em módulo único, versionada, com carimbo
      de auditoria. Falha fechada diante de câmbio inválido.
- [x] Categorização por preço real do provedor, não por nome de modelo.
- [x] `priceTable.js` **executado em processo**: busca 473 modelos, reaproveita
      o memo e grava no cache compartilhado do LibreChat.

### Segurança comercial
- [x] Autorização de modelo por plano **aplicada no servidor**, inserida na
      rota de chat de agentes depois de `buildEndpointOption`.
- [x] Falha fechada: preço desconhecido ou tabela indisponível bloqueia.
- [x] Endpoint NATIVO da OpenAI suportado, com preço vindo das tabelas do
      LibreChat. Os preços declarados no catálogo são conferidos contra essas
      tabelas em tempo de teste, o que detecta mudança de preço no upstream.

### Testes
- [x] **209 testes** passando (`npm run test:api` restrito aos módulos Nexora
      mais as suítes de rota afetadas).
- [x] Regressão introduzida e corrigida: o bloqueio de requisições sem `model`
      quebrou 14 testes do LibreChat; a causa era um bug real do middleware.

---

## Pendências — segurança (prioridade máxima)

### 1. Portão na resolução do modelo do agente
**Estado:** lacuna conhecida e documentada no código.

O middleware atual valida o modelo quando ele vem na requisição. Não valida
quando o modelo é resolvido a partir de um **agente salvo**, porque nesse ponto
da cadeia o modelo ainda não existe.

**Consequência concreta:** um usuário do plano Free que crie um agente
configurado com modelo premium não é barrado pelo portão de plano. O **saldo**
continua protegido pelo `checkBalance` nativo em qualquer caminho, então o
prejuízo é limitado pelos créditos do usuário — mas a regra de plano é
contornável por esse caminho.

**Onde corrigir:** na resolução do agente, em `initializeClient`
(`api/server/services/Endpoints/agents/initialize.js`). É um ponto único que
resolve simultaneamente os itens 1 e 2.

### 2. Rota compatível com OpenAI
`POST /api/agents/v1/chat/completions` (`api/server/routes/agents/openai.js`)
gera custo e não passa pelo portão de plano.

**Atenção ao corrigir:** nessa rota o campo `model` é o **agent_id**, não um
identificador de modelo. Aplicar o middleware atual ali quebraria a rota em vez
de protegê-la. A correção é a mesma do item 1.

### 3. Rotas de assistants
`assistants/chatV1.js` e `chatV2.js` usam o `validateModel` nativo, mas não o
portão de plano.

### 4. Geração de título
`addTitle` não passa por middleware de rota. **Avaliado como aceitável:** o
`titleModel` é definido pelo administrador no `librechat.yaml`, não pelo
usuário, e está fixado num modelo econômico. Fica registrado para não ser
descoberto como surpresa.

---

## Pendências — funcionalidades comerciais

### Atribuição de plano
`req.user.nexoraPlanId` é lido pelo middleware mas **nada o grava ainda**: não
há campo no schema nem migração. Na prática, toda conta resolve para Free.

Isso é o padrão seguro e correto para esta etapa, mas significa que as faixas
Basic, Plus e Pro do catálogo estão inalcançáveis por ora, e que o portão só é
exercitado no caminho Free.

### Não iniciado
- [ ] Landing page comercial.
- [ ] Integração com Asaas (checkout, webhooks idempotentes, assinaturas).
- [ ] Coleção de assinaturas e ciclo de renovação por pagamento confirmado.
- [ ] Painel administrativo financeiro (MRR, ARR, margem, custo por fornecedor).
- [ ] Gestão de modelos pelo painel (hoje a lista habilitada está no código).
- [ ] Roteamento automático (modalidade `Auto`).
- [ ] Reconciliação do custo reportado pelo provedor após a resposta.
- [ ] Limites globais de gasto e bloqueio emergencial (variáveis já declaradas
      no `.env.example`, sem efeito implementado).
- [ ] Limites de saída e contexto por plano aplicados na requisição (os valores
      existem em `plans.js`, mas ainda não são impostos).
- [ ] Compra de créditos adicionais.
- [ ] Testes E2E com Playwright.

---

## Bloqueado por dependência externa

| Item | Depende de |
|---|---|
| Subir a plataforma e conversar de verdade | Docker em execução e uma chave: `OPENROUTER_KEY` ou `OPENAI_API_KEY` |
| Validar o débito de créditos ponta a ponta | O mesmo |
| Checkout em sandbox | Credenciais do Asaas |
| Verificação de e-mail e recuperação de senha | Credenciais de SMTP |

**Nada foi executado ponta a ponta.** O serviço do Docker não estava em
execução durante o desenvolvimento, então a Fase 1 **não está validada**. Os
209 testes são testes de unidade com dependências injetadas — não são de
integração nem E2E.
