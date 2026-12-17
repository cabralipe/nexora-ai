#!/usr/bin/env node
/**
 * Nexora AI — Configuração inicial do ambiente.
 *
 * Cria o arquivo .env a partir de .env.example e gera os segredos locais que
 * ainda estiverem vazios. É idempotente: rodar de novo NUNCA sobrescreve um
 * valor já preenchido, então é seguro executar após uma atualização do
 * .env.example para preencher apenas o que faltou.
 *
 * Este script é o motor compartilhado pelos atalhos de cada sistema:
 *   - Windows : scripts/nexora-setup.ps1
 *   - Linux   : scripts/nexora-setup.sh
 *   - macOS   : scripts/nexora-setup.sh
 *
 * A lógica vive aqui, e não em cada shell, para que os três caminhos produzam
 * exatamente o mesmo resultado — sobretudo na geração de segredos, onde uma
 * divergência entre implementações seria uma falha de segurança silenciosa.
 *
 * Uso:
 *   node scripts/nexora-setup.mjs [--openrouter-key=<chave>] [--force-secrets]
 */

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = join(dirname(fileURLToPath(import.meta.url)), '..');
const caminhoEnv = join(raiz, '.env');
const caminhoExemplo = join(raiz, '.env.example');

/**
 * Segredos gerados automaticamente.
 *
 * `bytes` é o tamanho em BYTES; o valor gravado é hexadecimal, portanto tem o
 * dobro de caracteres. CREDS_KEY precisa de 32 bytes (AES-256) e CREDS_IV de
 * 16 bytes (tamanho de bloco do AES) — esses dois tamanhos são exigidos pelo
 * LibreChat e não podem ser alterados.
 */
const SEGREDOS = [
  { chave: 'CREDS_KEY', bytes: 32, nota: 'chave de criptografia de credenciais (AES-256)' },
  { chave: 'CREDS_IV', bytes: 16, nota: 'vetor de inicialização (bloco AES)' },
  { chave: 'JWT_SECRET', bytes: 32, nota: 'assinatura do token de sessão' },
  { chave: 'JWT_REFRESH_SECRET', bytes: 32, nota: 'assinatura do token de renovação' },
  { chave: 'MEILI_MASTER_KEY', bytes: 32, nota: 'acesso ao índice de busca' },
];

const args = process.argv.slice(2);
const forcarSegredos = args.includes('--force-secrets');
const chaveOpenRouter = (args.find((a) => a.startsWith('--openrouter-key=')) ?? '')
  .split('=')
  .slice(1)
  .join('=')
  .trim();

const cor = {
  ok: (t) => `\x1b[32m${t}\x1b[0m`,
  aviso: (t) => `\x1b[33m${t}\x1b[0m`,
  erro: (t) => `\x1b[31m${t}\x1b[0m`,
  forte: (t) => `\x1b[1m${t}\x1b[0m`,
  fraco: (t) => `\x1b[2m${t}\x1b[0m`,
};

/** Lê o valor atual de uma chave no conteúdo do .env. */
function lerValor(conteudo, chave) {
  const m = conteudo.match(new RegExp(`^${chave}=(.*)$`, 'm'));
  return m ? m[1].trim() : null;
}

/**
 * Define o valor de uma chave, preservando o resto do arquivo.
 * Acrescenta a linha ao final se a chave ainda não existir.
 */
function definirValor(conteudo, chave, valor) {
  const padrao = new RegExp(`^${chave}=.*$`, 'm');
  if (padrao.test(conteudo)) {
    return conteudo.replace(padrao, `${chave}=${valor}`);
  }
  return `${conteudo.replace(/\n*$/, '')}\n${chave}=${valor}\n`;
}

function principal() {
  console.log(cor.forte('\n  Nexora AI — configuração do ambiente\n'));

  if (!existsSync(caminhoExemplo)) {
    console.error(cor.erro('  .env.example não encontrado. Está na raiz do projeto?'));
    process.exit(1);
  }

  // 1. Criar o .env, preservando um existente.
  let criado = false;
  if (!existsSync(caminhoEnv)) {
    copyFileSync(caminhoExemplo, caminhoEnv);
    criado = true;
    console.log(`  ${cor.ok('criado')}   .env (a partir de .env.example)`);
  } else {
    console.log(`  ${cor.fraco('mantido')}  .env já existia — nada será sobrescrito`);
  }

  let conteudo = readFileSync(caminhoEnv, 'utf8');

  // 2. Gerar os segredos que ainda estiverem vazios.
  let gerados = 0;
  for (const { chave, bytes, nota } of SEGREDOS) {
    const atual = lerValor(conteudo, chave);
    const vazio = atual == null || atual === '';

    if (!vazio && !forcarSegredos) {
      console.log(`  ${cor.fraco('mantido')}  ${chave} ${cor.fraco(`(já definido)`)}`);
      continue;
    }

    conteudo = definirValor(conteudo, chave, randomBytes(bytes).toString('hex'));
    gerados += 1;
    console.log(`  ${cor.ok('gerado')}   ${chave} ${cor.fraco(`— ${nota}`)}`);
  }

  // 3. Garantir UID e GID.
  //
  // O docker-compose.yml usa `user: "${UID}:${GID}"` em três serviços (api,
  // meilisearch e rag_api). No Windows essas variáveis não existem no ambiente
  // e virariam ":", impedindo os contêineres de subir. No Linux e no macOS o
  // valor correto é o do usuário atual, para que os diretórios montados
  // (uploads, logs, images) não deem erro de permissão.
  const ehWindows = process.platform === 'win32';
  for (const [chave, valorUnix] of [
    ['UID', typeof process.getuid === 'function' ? process.getuid() : 1000],
    ['GID', typeof process.getgid === 'function' ? process.getgid() : 1000],
  ]) {
    const atual = lerValor(conteudo, chave);
    if (atual != null && atual !== '') {
      continue;
    }
    // 1000 é o usuário padrão da imagem Linux, adequado quando o host é Windows.
    const valor = ehWindows ? 1000 : valorUnix;
    conteudo = definirValor(conteudo, chave, valor);
    console.log(`  ${cor.ok('definido')} ${chave}=${valor} ${cor.fraco('— exigido pelo compose')}`);
  }

  // 4. Gravar a chave do OpenRouter, se fornecida.
  if (chaveOpenRouter) {
    conteudo = definirValor(conteudo, 'OPENROUTER_KEY', chaveOpenRouter);
    console.log(`  ${cor.ok('gravado')}  OPENROUTER_KEY`);
  }

  writeFileSync(caminhoEnv, conteudo, 'utf8');

  // 5. Dizer com honestidade o que ainda falta.
  const chaveAtual = lerValor(conteudo, 'OPENROUTER_KEY');
  const faltaChave = chaveAtual == null || chaveAtual === '';

  console.log(`\n  ${gerados} segredo(s) gerado(s)${criado ? ', .env criado' : ''}.`);

  if (faltaChave) {
    console.log(cor.aviso('\n  FALTA CONFIGURAR:'));
    console.log('    OPENROUTER_KEY está vazia. Sem ela o chat não responde.');
    console.log(cor.fraco('    Obtenha em https://openrouter.ai/keys e edite o .env,'));
    console.log(cor.fraco('    ou rode: node scripts/nexora-setup.mjs --openrouter-key=sk-or-...'));
  } else {
    console.log(cor.ok('\n  OPENROUTER_KEY configurada.'));
  }

  console.log(cor.forte('\n  Próximos passos:'));
  console.log('    1. Inicie o Docker Desktop (ou o serviço docker).');
  console.log('    2. docker compose up -d');
  console.log('    3. Abra http://localhost:3080');
  console.log('    4. Crie a conta administrativa:');
  console.log(cor.fraco('       npm run create-user -- <email> "<Nome>" <usuario>'));
  console.log(
    cor.fraco(
      '\n  Observação: o cadastro público vem DESLIGADO (ALLOW_REGISTRATION=false).\n' +
        '  Isso é deliberado: só habilite após validar os limites financeiros.\n',
    ),
  );
}

principal();
