# Nexora AI — Sistema de créditos e controle financeiro

Este documento explica como dinheiro vira crédito e como crédito vira consumo.
É o documento mais importante do projeto: um erro aqui custa dinheiro real a
cada requisição.

---

## 1. A âncora: 1 crédito = 1 micro-dólar

Toda a contabilidade repousa sobre uma única equivalência:

```
1 USD = 1.000.000 tokenCredits
```

Isso **não é uma escolha nossa** — é como o LibreChat já funciona. Foi
verificado lendo o código, não suposto. A cadeia completa:

| Etapa | Onde | O que acontece |
|---|---|---|
| 1 | API do OpenRouter | `pricing.prompt` vem em **USD por token** |
| 2 | `processModelData`<br>`packages/api/src/utils/tokens.ts:795` | multiplica por `1e6` → **USD por milhão de tokens** |
| 3 | `getMultiplier`<br>`packages/data-schemas/src/methods/tx.ts:683` | devolve essa taxa |
| 4 | `createTransaction` | calcula `tokens × taxa` e debita de `Balance.tokenCredits` |

Fazendo a álgebra da etapa 4:

```
tokens × (USD / 1.000.000 tokens) = USD × 10⁻⁶ = micro-dólares
```

Portanto `tokenCredits` **são** micro-dólares. Isso confirma o comentário que já
existe no schema nativo (`packages/data-schemas/src/schema/balance.ts`):

```js
// 1000 tokenCredits = 1 mill ($0.001 USD)
```

**Consequência prática:** alterar `CREDITS_PER_USD` em `pricing.js` muda o
significado de todo valor já gravado em `Balance` e `Transaction`. Não é uma
mudança de configuração — é uma migração de dados.

### Verificação executada

A cadeia foi comprovada rodando o `processModelData` do próprio LibreChat sobre
a resposta real da API do OpenRouter:

```
mistralai/mistral-nemo       -> { prompt: 0.029, completion: 0.03 }
anthropic/claude-sonnet-4.6  -> { prompt: 3,     completion: 15 }
```

Valores idênticos aos preços publicados pelo provedor.

---

## 2. Preço real, nunca preço inventado

Nenhum preço de modelo é escrito à mão no sistema de cobrança.

O `librechat.yaml` declara o endpoint com o nome `OpenRouter`. O LibreChat
compara `name.toLowerCase()` com o enum `FetchTokenConfig`
(`packages/data-provider/src/config.ts:5194`), que contém `openrouter`. Essa
correspondência é o gatilho: com `models.fetch: true`, o LibreChat busca o
catálogo no provedor e deriva a tabela de preços automaticamente.

> **Renomear o endpoint quebra a cobrança.** Sem a correspondência, nenhum
> modelo tem taxa conhecida e todos passam a ser cobrados pelo `defaultRate` de
> **US$ 6,00 por milhão de tokens** (`tx.ts:31`). Isso não gera erro: gera
> cobrança silenciosamente errada.

Os preços em `api/server/services/nexora/catalog.js` são **referência humana**,
usados para documentar e conferir a categorização. Eles não cobram nada.

### Por que não há bloco `headers` no endpoint

`getTokenConfigKey` calcula:

```js
willForwardUserScopedHeaders = !!endpointConfig.headers && !userProvidesURL
```

Sendo verdadeiro, a tabela de preços passa a ser cacheada **por usuário**
(`OpenRouter:<userId>`). Numa plataforma com muitos assinantes, isso significa
uma tabela fria e uma busca ao provedor por assinante novo. Abrimos mão da
atribuição cosmética (HTTP-Referer, X-Title) para ter uma tabela única e
compartilhada.

---

## 3. Conversão monetária: reais para créditos

Implementada em `api/server/services/nexora/pricing.js`, **único lugar** onde
câmbio é aplicado.

```
câmbio efetivo = NEXORA_BRL_PER_USD × (1 + NEXORA_FX_SAFETY_MARGIN_PCT/100)
créditos       = piso( orçamentoBRL / câmbio efetivo × 1.000.000 )
```

Com os padrões (5,40 BRL/USD e 8% de margem):

| Plano | Mensalidade | Orçamento de API | Créditos por ciclo | Margem bruta |
|---|---:|---:|---:|---:|
| Free | R$ 0,00 | R$ 0,30 | 51.440 | −R$ 0,30 |
| Basic | R$ 19,90 | R$ 5,00 | 857.338 | R$ 14,90 |
| Plus | R$ 39,90 | R$ 12,00 | 2.057.613 | R$ 27,90 |
| Pro | R$ 69,90 | R$ 22,00 | 3.772.290 | R$ 47,90 |

### Duas regras de arredondamento, deliberadamente opostas

- **Conceder** arredonda para **baixo** (`Math.floor`): nunca dar mais crédito
  do que o orçamento comporta.
- **Cobrar** arredonda para **cima** (`Math.ceil`): nunca cobrar menos do que o
  custo real.

Nenhuma das direções favorece o usuário contra a plataforma. Há teste para isso.

### A margem de segurança não entra no custo

A margem encarece o dólar **apenas na concessão**. O custo exibido ao
administrador (`creditsToBrlCost`) usa a cotação nominal.

O motivo é contábil: a margem é um colchão comercial, não um custo incorrido.
Se ela entrasse no custo, a "margem de contribuição" do painel nunca fecharia
com o faturamento real.

### `startBalance` é uma segunda fonte de verdade — e está amarrada

O `librechat.yaml` guarda `startBalance: 51440` como número literal, mas esse
número é **derivado** do orçamento do Free e do câmbio. Duas fontes de verdade
sobre dinheiro divergem em silêncio.

Por isso existe `coherence.spec.js`, que lê o `librechat.yaml` real e falha se o
literal deixar de bater com `brlToCredits`. Ao mudar o câmbio, rode os testes:
eles dirão o novo valor.

---

## 4. O que é nativo e não foi reimplementado

O LibreChat v0.8.9 já traz uma infraestrutura financeira robusta. Reescrevê-la
teria sido o erro mais caro possível. O que já existe:

| Requisito | Mecanismo nativo |
|---|---|
| Reserva de créditos antes da chamada | `reserveBalance` + `reservations[]` |
| Controle de concorrência | reserva atômica com `reservedCredits` |
| Operações atômicas de saldo | escrita condicional no documento |
| Bloqueio por saldo insuficiente | `checkBalance` lança e registra violação |
| Chamadas interrompidas | TTL na reserva + `release` idempotente |
| Prevenção de cobrança duplicada | `pendingRefill.transactionId` |
| Percentual consumido | `allotment` / `allottedAt` |
| Registro por requisição | coleção `Transaction` |

**Como a concorrência é resolvida:** cada requisição admitida reserva créditos
antes de executar. Duas requisições simultâneas competem pelo mesmo saldo e a
segunda só é admitida contra o que a primeira não reservou. A reserva é renovada
a cada meio-TTL enquanto a requisição vive, e liberada quando ela termina — uma
requisição cujo processo morreu tem os créditos devolvidos pela expiração.

Nossa camada **não** verifica saldo. Fazer isso criaria uma segunda fonte de
verdade sobre o mesmo número, que é pior do que ter uma.

---

## 5. Autorização de modelo por plano

Em `api/server/services/nexora/authorization.js`, aplicada por
`api/server/middleware/nexoraEnforcePlan.js`.

Filtrar o seletor de modelos na interface é conveniência, não segurança: o
cliente pode enviar qualquer `model` no corpo da requisição. A decisão é tomada
no servidor.

Quatro condições, **todas** afirmativas, ou a requisição é negada:

1. O administrador habilitou o modelo explicitamente.
2. O preço real do modelo é conhecido.
3. A categoria do modelo está liberada no plano.
4. A taxa do modelo está dentro do teto de preço do plano.

### Categorias derivadas do preço, não do nome

| Categoria | Taxa de saída (USD por milhão) |
|---|---|
| Econômico | até 1,00 |
| Avançado | até 10,00 |
| Premium | acima de 10,00 |

Nomes de modelo mudam; cravar uma lista de nomes significaria inventar catálogo
e ficar desatualizado. Derivar do preço mantém a classificação correta
automaticamente quando o provedor muda preços ou lança modelos.

O **teto de preço por plano** diferencia Basic de Plus sem listar nomes: ambos
acessam "avançados", mas o Plus alcança os mais caros.

### Habilitação explícita

O catálogo do OpenRouter traz **473 modelos**. Estar no catálogo não habilita
nada: a lista habilitada começa com 20 modelos escolhidos. Foram excluídas
variantes `:batch` (assíncronas), `:tee` (confidenciais), `:free` (limitadas por
taxa, inadequadas a produto pago), modelos de mídia e versões `preview`.

### Falha fechada

Preço desconhecido, tabela de preços indisponível, plano corrompido ou erro ao
consultar o catálogo **bloqueiam a chamada**. Um modelo que não sabemos cobrar é
um modelo que não podemos oferecer.

Um plano desconhecido resolve para o **menor** plano, nunca para o maior.

---

## 6. Lacunas conhecidas

Leia `TODO.md`. As de natureza financeira, resumidas:

- O portão de plano **não** cobre o modelo resolvido a partir de um **agente
  salvo** — naquele ponto da cadeia o modelo ainda não existe. O saldo segue
  protegido pelo `checkBalance` em qualquer caminho.
- A **reconciliação** com o custo efetivamente reportado pelo provedor ainda não
  foi implementada. Hoje vale a estimativa calculada sobre os tokens contados
  pelo LibreChat.
- Os **limites globais de gasto** e o **bloqueio emergencial** têm variáveis
  declaradas, mas ainda não têm efeito.
- Nenhum valor foi debitado de verdade: nada rodou ponta a ponta.

---

## 7. Operação

```bash
# Consultar saldos
npm run list-balances

# Creditar manualmente (usa a mesma unidade: micro-dólares)
npm run add-balance -- <email> 500000     # = US$ 0,50
```

Ao alterar o câmbio, recalcule `startBalance` rodando:

```bash
cd api && npx jest server/services/nexora/coherence
```

O teste informa o valor esperado quando ele diverge.
