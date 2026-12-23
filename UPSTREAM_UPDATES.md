# Nexora AI — Atualização a partir do LibreChat

## Estado atual

| Item | Valor |
|---|---|
| Base | LibreChat **v0.8.9** |
| Commit fixado | `d4e85d2205c78413ee27d631d7e3b7313556f21d` |
| Remoto | `upstream` → `https://github.com/LibreChat-AI/LibreChat.git` |
| Branch de trabalho | `nexora/main` |
| Licença | MIT, preservada em `LICENSE` |

> Observação: o repositório canônico do projeto é `danny-avila/LibreChat`. A
> organização `LibreChat-AI/LibreChat` espelha o mesmo conteúdo e é a URL
> registrada aqui como `upstream`. O clone inicial foi feito do canônico e o
> remoto apontado para a URL da organização.

---

## Por que atualizar costuma ser tranquilo

A camada comercial vive quase toda em arquivos próprios. As alterações em
arquivos do LibreChat são estas, e só estas:

| Arquivo | Alteração | Risco de conflito |
|---|---|---|
| `api/server/routes/agents/chat.js` | 1 import + 1 `router.use` | **médio** — é a rota de chat, mexida com frequência |
| `.env.example` | 3 valores + seção ao final | baixo |
| `.gitignore` | 1 exceção | baixo |
| `Dockerfile` | cache persistente do npm + tetos de rede no `npm ci` | **médio** — o upstream mexe nesse bloco |
| `.dockerignore` | exclusões de contexto (`**/dist`, `e2e`, logs do build) | baixo |
| `librechat.yaml` | arquivo nosso | nenhum — ignorado no upstream |

Tudo o mais é arquivo novo.

---

## Procedimento

### 1. Preparar

```bash
git status                        # a árvore precisa estar limpa
git checkout -b nexora/atualizacao-0.8.x
```

### 2. Buscar e inspecionar antes de mesclar

```bash
git fetch upstream --tags
git tag -l 'v0.8.*' | tail -5
```

Leia o `UPGRADING.md` do upstream e o changelog da versão. **Procure
especificamente por mudanças em:**

- `packages/data-schemas/src/schema/balance.ts` — mudou o formato do saldo?
- `packages/data-schemas/src/methods/tx.ts` — mudou `getMultiplier` ou
  `defaultRate`?
- `packages/api/src/utils/tokens.ts` — mudou `processModelData`?
- `packages/data-provider/src/config.ts` — mudou o enum `FetchTokenConfig`?
- `api/server/routes/agents/chat.js` — mudou a cadeia de middlewares?

Essas cinco são as dependências reais da nossa camada financeira.

### 3. Mesclar

```bash
git merge v0.8.X
```

### 4. Resolver conflitos

O conflito provável é em `api/server/routes/agents/chat.js`. A resolução é
quase sempre: aceitar a versão do upstream e **reinserir** nossas duas linhas.

```js
const { nexoraEnforcePlan } = require('~/server/middleware/nexoraEnforcePlan');
```

```js
router.use(buildEndpointOption);
router.use(nexoraEnforcePlan);   // obrigatoriamente DEPOIS de buildEndpointOption
```

A ordem não é negociável: antes de `buildEndpointOption` o modelo ainda não foi
resolvido, e o portão passaria a validar o valor errado.

### 5. Reconstruir e verificar

```bash
npm install
npm run build:data-provider && npm run build:data-schemas && npm run build:api

# Coerência da configuração e da matemática financeira
cd api && npx jest server/services/nexora server/middleware/nexoraEnforcePlan

# Regressão nas rotas que montam o chat
npx jest server/routes/agents/__tests__
```

### 6. Verificar o que os testes não pegam

```bash
# O yaml ainda valida contra o schema da nova versão?
node -e "
const fs=require('fs'), yaml=require('js-yaml');
const { configSchema } = require('librechat-data-provider');
const r = configSchema.strict().safeParse(yaml.load(fs.readFileSync('librechat.yaml','utf8')));
console.log(r.success ? 'yaml valido' : r.error.issues);
"

# As variáveis que acrescentamos continuam presentes?
git diff v0.8.X --stat -- .env.example
```

---

## Sinais de alerta

Pare e investigue se, após a atualização:

| Sintoma | Provável causa |
|---|---|
| Modelos passam a custar muito mais | `FetchTokenConfig` mudou e a tabela de preços não está sendo buscada — tudo caiu no `defaultRate` de US$ 6/M |
| `coherence.spec.js` falha no `startBalance` | o cálculo de crédito ou o padrão de câmbio mudou |
| Saldo não é debitado | a chave do cache de preços mudou, ou `balance.enabled` deixou de ser lido |
| Testes de rota com erro 500 | a cadeia de middlewares mudou, ou um mock do upstream deixou de expor algo que usamos |

O primeiro é o mais perigoso: **não gera erro**, só cobrança errada. Após toda
atualização, confirme que a tabela de preços carrega:

```bash
node -r module-alias/register -e "
require('./api/server/services/nexora/priceTable').getPriceTable()
  .then(t => console.log(t ? Object.keys(t).length + ' modelos precificados' : 'FALHOU'));
"
```

---

## Rollback

```bash
git checkout nexora/main           # a branch anterior permanece intacta
docker compose down
docker compose up -d
```

Como a atualização é feita em branch separada, reverter é trocar de branch.
Atenção: migrações de banco aplicadas pela versão nova **não** são revertidas
por isso. Faça backup do MongoDB antes de atualizar em produção.
