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
