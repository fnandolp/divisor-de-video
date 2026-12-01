import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT, startServer, openBrowser } from './helpers.mjs';
import { partName } from '../src/split-core.js';

const A = path.join(ROOT, 'tests', 'fixtures', 'out', 'a.mp4');
let server, url, browser, context;

before(async () => {
  execFileSync(path.join(ROOT, 'tests', 'fixtures', 'make-fixtures.sh'), { stdio: 'ignore' });
  ({ server, url } = await startServer());
  ({ browser, context } = await openBrowser());
});
after(async () => { await browser?.close(); server?.close(); });

async function openPage() {
  const page = await context.newPage();
  await page.goto(url + '/index.html');
  return page;
}

test('divide o vídeo e lista os links de download', { timeout: 300_000 }, async () => {
  const page = await openPage();
  await page.setInputFiles('#file', A);
  await page.fill('#limit', '5,5');
  await page.selectOption('#unit', 'MB');
  await page.click('#start');
  await page.waitForSelector('#results a[download]', { timeout: 240_000 });
  const names = await page.$$eval('#results a[download]', as => as.map(a => a.getAttribute('download')));
  assert.ok(names.length >= 3, `só ${names.length} links`);
  names.forEach((n, i) => assert.equal(n, partName('a.mp4', i + 1, names.length)));
  const sizes = await page.$$eval('#results a[download]', as => Promise.all(as.map(async a => (await (await fetch(a.href)).blob()).size)));
  sizes.forEach(s => assert.ok(s <= 5_500_000, `parte de ${s} bytes`));
  assert.equal(await page.isDisabled('#start'), false);
  await page.close();
});

test('vídeo já abaixo do limite: avisa e não gera arquivos', { timeout: 120_000 }, async () => {
  const page = await openPage();
  await page.setInputFiles('#file', A);
  await page.fill('#limit', String(Math.ceil(statSync(A).size / 1e6) + 1));
  await page.click('#start');
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('já está abaixo do limite'));
  assert.equal(await page.$$eval('#results a[download]', as => as.length), 0);
  await page.close();
});

test('limite zero deixa o botão desabilitado', async () => {
  const page = await openPage();
  await page.setInputFiles('#file', A);
  await page.fill('#limit', '0');
  assert.equal(await page.isDisabled('#start'), true);
  await page.fill('#limit', '3');
  assert.equal(await page.isDisabled('#start'), false);
  await page.close();
});

test('lembra o último limite usado', async () => {
  const page = await openPage();
  await page.fill('#limit', '7,5');
  await page.selectOption('#unit', 'GB');
  await page.reload();
  assert.equal(await page.inputValue('#limit'), '7,5');
  assert.equal(await page.inputValue('#unit'), 'GB');
  await page.close();
});

test('mostra nome e tamanho do arquivo escolhido', async () => {
  const page = await openPage();
  await page.setInputFiles('#file', A);
  const info = await page.textContent('#fileinfo');
  assert.match(info, /a\.mp4/);
  assert.match(info, /15,8 MB/);
  await page.close();
});

test('campo de recuo começa com 5 segundos', async () => {
  const page = await openPage();
  assert.equal(await page.inputValue('#overlap'), '5');
  await page.close();
});

test('recuo inválido desabilita o botão', async () => {
  const page = await openPage();
  await page.setInputFiles('#file', A);
  await page.fill('#limit', '5,5');
  for (const bad of ['61', '-1', 'abc']) {
    await page.fill('#overlap', bad);
    assert.equal(await page.isDisabled('#start'), true, bad);
  }
  await page.fill('#overlap', '2,5');
  assert.equal(await page.isDisabled('#start'), false);
  await page.close();
});

test('lista mostra o trecho de cada parte, com recuo de 5 s', { timeout: 300_000 }, async () => {
  const page = await openPage();
  await page.setInputFiles('#file', A);
  await page.fill('#limit', '5,5');
  await page.selectOption('#unit', 'MB');
  await page.fill('#overlap', '5');
  await page.click('#start');
  await page.waitForSelector('#results a[download]', { timeout: 240_000 });
  const ranges = await page.$$eval('#results .range', els => els.map(e => e.textContent));
  const links = await page.$$eval('#results a[download]', as => as.length);
  assert.equal(ranges.length, links);
  const secs = (t) => t.split(':').reduce((acc, x) => acc * 60 + Number(x), 0);
  const parsed = ranges.map(r => { const m = r.match(/^([\d:]+) – ([\d:]+)$/); assert.ok(m, r); return [secs(m[1]), secs(m[2])]; });
  assert.equal(parsed[0][0], 0);
  parsed.slice(1).forEach(([start], i) => assert.ok(start <= parsed[i][1] - 5, `${ranges[i + 1]} vs ${ranges[i]}`));
  await page.close();
});

test('lembra o último recuo usado', async () => {
  const page = await openPage();
  await page.fill('#overlap', '7');
  await page.reload();
  assert.equal(await page.inputValue('#overlap'), '7');
  await page.close();
});
