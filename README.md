# Nexora AI

Plataforma de inteligência artificial multimodelos com assinaturas em reais.

Construída sobre o [LibreChat](https://github.com/danny-avila/LibreChat)
(licença MIT), fixada na versão **v0.8.9**. O README original do projeto base
está preservado em [`README.librechat.md`](./README.librechat.md) e o aviso de
copyright em [`LICENSE`](./LICENSE).

---

## Estado do projeto

Leia **[`TODO.md`](./TODO.md)** antes de qualquer coisa. Ele diz exatamente o
que está pronto e verificado, o que é lacuna conhecida e o que depende de
credenciais externas.

Resumo honesto: o núcleo financeiro e a autorização por plano estão
implementados e cobertos por **186 testes de unidade**. **Nada rodou ponta a
ponta ainda** — a plataforma não foi iniciada porque o Docker não estava em
execução durante o desenvolvimento. A landing page, o Asaas e o painel
administrativo financeiro **não foram iniciados**.

---

## Como executar

### Pré-requisitos

- Node.js 20 ou superior
- Docker em execução (Docker Desktop, no Windows)
- Cerca de 15 GB livres em disco
- **Pelo menos 5 GB de RAM na VM do Docker** (veja abaixo)
- Uma chave do OpenRouter: https://openrouter.ai/keys

No Windows, o Docker Desktop roda numa VM do WSL2 que, por padrão, fica com
metade da RAM física. Numa máquina de 8 GB isso dá 3,78 GB — pouco para a
construção da imagem, que compila o front-end inteiro. O sintoma não é um erro
de memória: o kernel da VM entra em *global OOM* e começa a matar processos,
então o que aparece é `ECONNRESET` no `npm ci`, ou o build morrendo com
`error reading from server: EOF` quando a vítima é o próprio BuildKit. Parece
falha de rede, e não é.

Confira com `docker info --format '{{.MemTotal}}'`. Se der menos que ~5 GB, crie
`%USERPROFILE%\.wslconfig`:

```ini
[wsl2]
memory=5GB
swap=8GB
```

e aplique com `wsl --shutdown` (o Docker Desktop reinicia a VM sozinho; os
contêineres com `restart=unless-stopped` voltam no lugar). O `swap` existe para
absorver o pico da compilação sem tirar mais RAM do Windows.

### Passo a passo

**1. Configurar o ambiente**

```powershell
# Windows
.\scripts\nexora-setup.ps1
```

```bash
# Linux e macOS
./scripts/nexora-setup.sh
```

O script gera os segredos locais (`CREDS_KEY`, `CREDS_IV`, `JWT_SECRET`,
`JWT_REFRESH_SECRET`, `MEILI_MASTER_KEY`) e cria o `.env`. É idempotente: rodar
de novo nunca sobrescreve um valor já preenchido.

**2. Informar uma chave de provedor**

Há dois caminhos. Edite o `.env` e preencha **um** deles:

```
# Caminho recomendado: dá acesso a GPT, Claude, Gemini, DeepSeek e Mistral
OPENROUTER_KEY=sk-or-v1-...

# Alternativa: só modelos da OpenAI
OPENAI_API_KEY=sk-proj-...
```

Os dois funcionam e podem conviver, mas têm **regimes de preço diferentes**:

| | OpenRouter | OpenAI nativo |
|---|---|---|
| Origem do preço | buscado ao vivo no provedor | tabelas estáticas do LibreChat |
| Formato do ID | `openai/gpt-4o-mini` | `gpt-4o-mini` |
| Modelos | todos os provedores | só OpenAI |

Só o OpenRouter entrega a premissa de **multimodelos** do produto. Com apenas a
chave da OpenAI você consegue validar o chat, a cobrança e o portão de planos —
mas não vai ver Claude, Gemini, DeepSeek nem Mistral.

Para gravar a chave do OpenRouter pelo script:

```powershell
.\scripts\nexora-setup.ps1 -OpenRouterKey "sk-or-v1-..."
```

**3. Subir a plataforma**

```powershell
.\scripts\nexora-build.ps1
```

Faz o mesmo que `docker compose up -d --build`, com duas diferenças que só
importam na primeira construção: grava um log legível em `build-nexora.log` e
**impede o Windows de suspender a máquina enquanto o build roda**.

A primeira execução **constrói a imagem a partir do fonte local** e leva
vários minutos — nesta máquina, mais de uma hora. Isso é necessário: o
`docker-compose.yml` padrão usa uma imagem pré-construída do LibreChat, que não
contém o código comercial da Nexora. O `docker-compose.override.yml` (versionado,
obrigatório) troca essa imagem pela construção local e monta o `librechat.yaml`.

> **Não feche a tampa nem mande suspender durante o build.** Se a máquina
> suspender, a VM do WSL2 congela junto e, ao voltar, as conexões abertas já
> morreram: o `npm ci` cai com `Client network socket disconnected before secure
> TLS connection was established`, que parece falha de rede e não é. O script
> bloqueia a suspensão *por ociosidade*; suspender à mão continua quebrando.

Se a instalação de dependências cair mesmo assim, rode de novo: o `Dockerfile`
guarda o cache do npm num volume persistente (`--mount=type=cache`), então a
tentativa seguinte retoma de onde parou em vez de rebaixar tudo.

Acompanhe os registros até a aplicação responder:

```bash
docker compose logs -f api
```

**4. Acessar**

http://localhost:3080

**5. Criar a conta administrativa**

O cadastro público vem **desligado** de propósito (`ALLOW_REGISTRATION=false`),
porque os limites financeiros ainda não foram validados ponta a ponta. Crie a
conta pela linha de comando:

```bash
npm run create-user -- seu@email.com "Seu Nome" seuusuario
```

---

## Arquivos que você precisa conhecer

| Arquivo | Para quê |
|---|---|
| `.env` | chaves e segredos. **Nunca versionar** |
| `librechat.yaml` | gateway de modelos e controle de saldo |
| `api/server/services/nexora/plans.js` | preços, orçamentos e limites dos planos |
| `api/server/services/nexora/catalog.js` | modelos habilitados |

Para trocar o nome da plataforma, altere **apenas** `APP_TITLE` no `.env`.

---

## Planos

| Plano | Mensalidade | Orçamento de API | Créditos | Modelos |
|---|---:|---:|---:|---|
| Free | R$ 0,00 | R$ 0,30 | 51.440 | econômicos |
| Basic | R$ 19,90 | R$ 5,00 | 857.338 | + avançados até US$ 4/M |
| Plus | R$ 39,90 | R$ 12,00 | 2.057.613 | + avançados até US$ 12/M |
| Pro | R$ 69,90 | R$ 22,00 | 3.772.290 | + premium |

Créditos são **micro-dólares**: 1 USD = 1.000.000 de créditos. A derivação está
em [`BILLING.md`](./BILLING.md).

---

## Documentação

| Documento | Conteúdo |
|---|---|
| [`TODO.md`](./TODO.md) | estado real: pronto, pendente e bloqueado |
| [`BILLING.md`](./BILLING.md) | créditos, câmbio e autorização por plano |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | estrutura e decisões registradas |
| [`UPSTREAM_UPDATES.md`](./UPSTREAM_UPDATES.md) | como atualizar a partir do LibreChat |

---

## Testes

```bash
# Núcleo comercial
cd api && npx jest server/services/nexora server/middleware/nexoraEnforcePlan

# Regressão nas rotas de chat
cd api && npx jest server/routes/agents/__tests__
```

Os testes do núcleo comercial não precisam de banco nem de rede.

---

## Avisos

- O cadastro público está desligado. Só habilite após validar os limites
  financeiros em execução real.
- `NEXORA_BILLING_DEV_MODE` simula pagamentos sem cobrança. **Jamais** habilite
  em produção.
- Alterar `NEXORA_BRL_PER_USD` muda quantos créditos cada plano concede. Rode
  `npx jest server/services/nexora/coherence` depois: o teste informa o novo
  valor esperado para `startBalance`.
