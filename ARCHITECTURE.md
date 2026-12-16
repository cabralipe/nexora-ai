# Nexora AI — Arquitetura

## Princípio: sobreposição, não bifurcação

A plataforma é o LibreChat v0.8.9 (MIT) com uma camada comercial **por cima**.
A decisão central do projeto é não reescrever o que já existe.

Isso não é economia de esforço: a infraestrutura financeira do LibreChat
(reserva atômica de créditos, controle de concorrência, idempotência de
recarga) é código maduro e testado. Uma reimplementação nossa seria uma
superfície nova de bugs exatamente onde um bug custa dinheiro.

### Consequência prática

Quase todo o código novo vive em diretórios próprios:

```
api/server/services/nexora/        módulos comerciais
api/server/middleware/nexora*.js   aplicação das regras na requisição
scripts/nexora-*                   configuração do ambiente
```

As alterações em arquivos do LibreChat somam **poucas linhas**:

| Arquivo | Alteração |
|---|---|
| `api/server/routes/agents/chat.js` | 2 linhas: importa e insere um middleware |
| `.env.example` | 3 valores alterados + seção comercial ao final |
| `.gitignore` | exceção para versionar `librechat.yaml` |

Isso mantém `git pull upstream` viável. Veja `UPSTREAM_UPDATES.md`.

---

## Componentes

### `pricing.js` — conversão monetária
Único lugar onde câmbio é aplicado. Expõe a âncora `CREDITS_PER_USD = 1e6`,
derivada do próprio código do LibreChat (detalhe em `BILLING.md`). Valida as
entradas e **lança** em vez de devolver valor silenciosamente errado.

### `plans.js` — regras comerciais
Os quatro planos, seus orçamentos, limites e categorias liberadas. A validação
recusa plano pago cujo orçamento de API alcance a mensalidade — margem negativa
não é configuração, é defeito.

Categoriza modelos pelo **preço real**, não pelo nome.

### `catalog.js` — lista habilitada
Os 20 modelos habilitados por padrão, com identificadores reais obtidos da API
do OpenRouter. Os preços no arquivo são referência humana e **não cobram nada**.

### `priceTable.js` — preços vigentes
Lê a tabela de preços do cache compartilhado do LibreChat e a preenche quando
fria, reaproveitando o `processModelData` nativo. Devolve `null` quando o preço
não pode ser obtido; quem chama deve negar.

### `authorization.js` — decisão
Função pura: dado um modelo, um plano, a tabela de preços e a lista habilitada,
decide. Pura de propósito — é testável exaustivamente e não depende de rede.

Expõe também `listAuthorizedModels`, derivada da **mesma** regra, para que a
interface nunca ofereça algo que o servidor recusaria.

### `nexoraEnforcePlan.js` — aplicação
Middleware que transforma a decisão em efeito HTTP.

---

## Por que o middleware fica onde fica

Na cadeia da rota de chat de agentes:

```
validateChatMessageIds
restoreResumeContext
createMessageFilterPii
moderateText
checkAgentAccess
checkAgentResourceAccess
validateConvoAccess
guardSubagentThreadTurn
buildEndpointOption      <- o modelo é resolvido aqui
nexoraEnforcePlan        <- nossa regra entra aqui
controller               <- a chamada paga acontece daqui pra frente
```

**Depois de `buildEndpointOption`** porque é esse middleware que resolve o
modelo efetivo, inclusive quando ele vem de um `modelSpec`. Validar antes
deixaria passar um modelo trocado depois.

**Antes do controller** porque é dali em diante que o dinheiro é gasto.

Observação relevante: `validateModel` está **comentado** nessa rota no upstream.
Não havia validação de modelo por plano ali.

---

## Fluxo de uma requisição

```
usuário envia mensagem
  │
  ├─ autenticação e permissões         (nativo)
  ├─ buildEndpointOption               (nativo) → modelo resolvido
  │
  ├─ nexoraEnforcePlan                 (Nexora)
  │    ├─ sem modelo? segue            ← resume e agentes salvos
  │    ├─ tabela de preços             → indisponível? BLOQUEIA
  │    ├─ habilitado pelo admin?       → não? BLOQUEIA
  │    ├─ preço conhecido?             → não? BLOQUEIA
  │    ├─ categoria no plano?          → não? BLOQUEIA
  │    └─ dentro do teto?              → não? BLOQUEIA
  │
  ├─ checkBalance                      (nativo)
  │    └─ reserva créditos atomicamente → sem saldo? BLOQUEIA
  │
  ├─ chamada ao OpenRouter
  │
  ├─ spendTokens                       (nativo) → grava Transaction, debita
  └─ release da reserva                (nativo)
```

Os dois portões são complementares e não se sobrepõem: o nosso decide **o quê**
pode ser usado; o nativo decide **se há saldo** para usar.

---

## Decisões registradas

### Por que não Supabase
O LibreChat depende de MongoDB para conversas, mensagens e saldo, e de
PostgreSQL com pgvector apenas para RAG. Trocar o MongoDB exigiria reescrever a
camada de dados inteira, incluindo o controle de saldo — o oposto do princípio
de sobreposição.

### Por que a categorização é por preço
Listar nomes de modelo criaria uma lista que envelhece e que, para ser
preenchida, exigiria inventar identificadores. Derivar do preço informado pelo
provedor é autoatualizável e verificável.

### Por que não há bloco `headers` no endpoint
Porque ele tornaria o cache de preços por usuário. Detalhe em `BILLING.md`.

### Por que `librechat.yaml` foi retirado do `.gitignore`
No upstream é configuração de cada usuário. Aqui define o gateway de modelos e o
controle de saldo: é parte do produto e precisa ser revisada como código. Não
contém segredos — apenas referências `${VARIÁVEL}`.

### Por que a lógica de configuração está num `.mjs`
Os scripts `.ps1` e `.sh` apenas conferem pré-requisitos e delegam. Três
implementações independentes de geração de segredos poderiam divergir, e uma
divergência em geração de chaves é uma falha de segurança silenciosa.

---

## Premissas

- **Tenant único.** `priceTable.js` lê e escreve a tabela de preços na chave sem
  escopo de tenant. Correto para esta instalação; ao adotar multi-tenant, a
  chave precisa considerar o tenant.
- **Um gateway.** O OpenRouter é o único endpoint configurado. Acrescentar
  provedores diretos exige estender `priceTable.js`, já que cada provedor expõe
  preços de forma distinta.
