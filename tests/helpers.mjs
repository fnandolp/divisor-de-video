// Utilidades de teste: servidor estático local + Chromium com o núcleo do FFmpeg
// servido localmente (o CDN fica inacessível no ambiente de testes).
import { createServer } from 'node:http';
import { readFile, stat, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CORE_DIR = path.join(ROOT, 'tests', '.core');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.css': 'text/css' };

export async function ensureCore() {
  const js = path.join(CORE_DIR, 'package', 'dist', 'esm', 'ffmpeg-core.js');
  if (!existsSync(js)) {
    await mkdir(CORE_DIR, { recursive: true });
    const tgz = execFileSync('npm', ['pack', '@ffmpeg/core@0.12.10', '--silent'], { cwd: CORE_DIR }).toString().trim();
    execFileSync('tar', ['xzf', tgz], { cwd: CORE_DIR });
  }
  return path.dirname(js);
}

export function startServer() {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      try {
        const p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
        if (!p.startsWith(ROOT) || !(await stat(p)).isFile()) throw new Error();
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' });
        res.end(await readFile(p));
      } catch { res.writeHead(404); res.end(); }
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

export async function openBrowser() {
  const coreDir = await ensureCore();
  const { chromium } = require('playwright');
  const browser = await chromium.launch();
  const context = await browser.newContext();
  await context.route('https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/*', async (route) => {
    const name = path.basename(new URL(route.request().url()).pathname);
    await route.fulfill({
      body: await readFile(path.join(coreDir, name)),
      headers: { 'Content-Type': TYPES[path.extname(name)], 'Access-Control-Allow-Origin': '*' },
    });
  });
  return { browser, context };
}
