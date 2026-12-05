/**
 * Captura screenshots responsivos do HUD do assistente e despeja geometria
 * útil para depurar layout. Requer o app rodando em BASE_URL.
 *
 * Uso: BASE_URL=http://127.0.0.1:3000 node scripts/dev/screenshot-responsive.mjs
 * Saída: SHOT_DIR (padrão: <tmp>/calmon-screenshots).
 */
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { chromium, request as pwRequest } from 'playwright';

const base = process.env.BASE_URL || 'http://127.0.0.1:3000';
const outDir = process.env.SHOT_DIR || path.join(os.tmpdir(), 'calmon-screenshots');
fs.mkdirSync(outDir, { recursive: true });
const uname = `shot_${Date.now().toString(36)}`;
const req = await pwRequest.newContext({ baseURL: base });
const reg = await req.post('/api/v1/auth/register-personal', {
  data: { username: uname, display_name: 'Shot User', password: 'E2EPassword123!' },
  failOnStatusCode: false,
});
console.log('register', reg.status());
const state = await req.storageState();
const browser = await chromium.launch();
for (const [w, h, name] of [
  [390, 844, 'mobile390'],
  [430, 932, 'mobile430'],
  [768, 1024, 'tablet768'],
  [1280, 800, 'desktop1280'],
]) {
  const ctx = await browser.newContext({ baseURL: base, viewport: { width: w, height: h }, storageState: state });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('pageerror', name, e.message));
  await page.goto('/assistente', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3500);
  const skip = page.getByRole('button', { name: 'Fechar boas-vindas' });
  if (await skip.isVisible().catch(() => false)) await skip.click();
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(outDir, `${name}.png`), fullPage: false });
  const info = await page.evaluate(() => {
    const root = document.querySelector('.calmon-hud-root');
    const stage = document.querySelector('.calmon-hud-stage');
    const center = document.querySelector('.calmon-hud-center');
    const rect = (el) => el ? (({ x, y, width, height, top, bottom, left, right }) => ({ x, y, width, height, top, bottom, left, right }))(el.getBoundingClientRect()) : null;
    return {
      root: rect(root),
      stage: rect(stage),
      center: rect(center),
      scrollHeight: root?.scrollHeight,
      clientHeight: root?.clientHeight,
      stageStyle: stage ? getComputedStyle(stage).gridTemplateColumns : null,
      texts: [...document.querySelectorAll('.calmon-hud-root *')].filter((el) => el.children.length === 0 && el.textContent?.trim()).slice(0, 80).map((el) => el.textContent?.trim()),
    };
  });
  console.log(name, JSON.stringify(info, null, 2));
  await ctx.close();
}
await browser.close();
await req.dispose();
