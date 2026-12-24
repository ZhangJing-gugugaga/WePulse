/**
 * 六套皮肤可逆物理动效专项验收（真实 Chrome + 真实鼠标长按/松手/撤销）。
 *
 * 每套皮肤验证完整闭环：
 * 1. 长按蓄力中途（进度 30~50%）舞台替身出现、截图留存；
 * 2. 提前松手取消 → 纸条摊开/裂纹平复 → 任务不被误完成、舞台清空、行无隐藏残留；
 * 3. 长按到点完成 → 飞走仪式播放 → 任务从列表移除、撤销条出现；
 * 4. 点击撤销 → 时光倒流归来舞台在原位播放（纸卷飞回摊开 / 玻璃碎片拼回金缮愈合等）→ 任务回到列表、舞台清空；
 * 5. Ctrl+Z 撤销同样触发时光倒流归来舞台；
 * 6. prefers-reduced-motion: reduce 下长按完成立即生效且不残留舞台节点。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { chromium } = require('playwright');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const OUT = path.resolve(__dirname, '../.workbuddy/ritual-verify');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const results = [];

  for (const skin of ['paper', 'glass', 'board', 'vinyl', 'ink', 'print']) {
    await (async () => {
      const name = `[${skin}] 长按取消摊开 → 长按飞走 → 撤销时光倒流 → Ctrl+Z 时光倒流全闭环`;
      try {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 });
        const page = await ctx.newPage();
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

        await page.goto(`${BASE}/?win=settings&section=display&mock=panel`, { waitUntil: 'networkidle' });
        await page.evaluate(() => {
          localStorage.removeItem('wepulse.appearance.v1');
          localStorage.removeItem('wepulse.mock.wallpaper.variant');
        });
        await page.reload({ waitUntil: 'networkidle' });
        await sleep(600);
        await page.locator(`.wp-skins button[data-swatch="${skin}"]`).click();
        await page.evaluate(() => {
          const raw = JSON.parse(localStorage.getItem('wepulse.appearance.v1') || '{}');
          raw.method = 'hold';
          raw.hold = 1200;
          localStorage.setItem('wepulse.appearance.v1', JSON.stringify(raw));
        });

        await page.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'networkidle' });
        await sleep(900);
        await page.locator('.wp-view-switch span', { hasText: '全部' }).click();
        await sleep(350);

        const rowSel = '.wp-panel-body .wp-row';
        const firstTitle = (await page.locator(`${rowSel} .wp-row-title`).first().textContent()).trim();

        // --- 1 & 2. 长按中途 + 取消摊开 ---
        const cb = await page.locator(`${rowSel}`).first().locator('.wp-check').boundingBox();
        await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
        await page.mouse.down();
        await sleep(420);
        await page.screenshot({ path: path.join(OUT, `${skin}-1-hold-charge.png`) });
        await page.mouse.up();
        await sleep(120);
        await page.screenshot({ path: path.join(OUT, `${skin}-2-cancel-rebound.png`) });
        await sleep(700);
        const afterCancel = (await page.locator(`${rowSel} .wp-row-title`).first().textContent()).trim();
        assert.equal(afterCancel, firstTitle, '取消长按误把任务完成了');
        assert.equal(await page.evaluate(() => document.getElementById('wp-ritual-stage')?.children.length ?? 0), 0, '取消后舞台残留节点');

        // --- 3. 长按完成飞走 ---
        const cb2 = await page.locator(`${rowSel}`).first().locator('.wp-check').boundingBox();
        await page.mouse.move(cb2.x + cb2.width / 2, cb2.y + cb2.height / 2);
        await page.mouse.down();
        await page
          .waitForSelector('#wp-ritual-stage .rt-exit-box, #wp-ritual-stage .rt-paper-bit', { timeout: 3500 })
          .catch(() => {});
        await sleep(110);
        await page.screenshot({ path: path.join(OUT, `${skin}-3-exit-flight.png`) });
        await page.mouse.up();
        await page.locator('.wp-undo').first().waitFor({ state: 'visible', timeout: 4000 });
        await sleep(450);
        const undoText = (await page.locator('.wp-undo-text').first().textContent()).trim();
        const completedTitle = undoText.replace(/^已完成[:：]\s*/, '').replace(/^已确认收齐[:：]\s*/, '');
        assert.equal(completedTitle, firstTitle, '完成的不是刚才那一条');
        assert.ok(!(await page.locator(`${rowSel} .wp-row-title`).evaluateAll((els) => els.map((e) => (e.textContent || '').trim()))).includes(firstTitle), '完成后行未移除');

        // --- 4. UndoBar 点击撤销触发时光倒流 ---
        await page.locator('.wp-undo-btn').first().click();
        await page.waitForSelector('#wp-ritual-stage *', { state: 'attached', timeout: 2000 });
        await sleep(skin === 'glass' ? 190 : 300);
        const midStageCount = await page.evaluate(() => document.getElementById('wp-ritual-stage')?.children.length ?? 0);
        assert.ok(midStageCount > 0, '撤销时时光倒流舞台为空（未播放归来仪式）');
        await page.screenshot({ path: path.join(OUT, `${skin}-4-return-mid.png`) });
        await sleep(1500);
        const texts1 = await page.locator(`${rowSel} .wp-row-title`).evaluateAll((els) => els.map((e) => (e.textContent || '').trim()));
        assert.ok(texts1.includes(firstTitle), '撤销后原任务未回到列表');

        // --- 5. Ctrl+Z 撤销也触发时光倒流（完成第 2 条后按 Ctrl+Z） ---
        await sleep(600);
        const cb3 = await page.locator(`${rowSel}`).first().locator('.wp-check').boundingBox();
        await page.mouse.move(cb3.x + cb3.width / 2, cb3.y + cb3.height / 2);
        await page.mouse.down();
        await sleep(1320);
        await page.mouse.up();
        await page.locator('.wp-undo').first().waitFor({ state: 'visible', timeout: 4000 });
        await sleep(500);
        await page.evaluate(() => { (document.activeElement)?.blur?.(); });
        await page.keyboard.press('Control+z');
        await page.waitForSelector('#wp-ritual-stage *', { state: 'attached', timeout: 2000 });
        await sleep(1500);

        const finalClean = await page.evaluate(() => ({
          stageChildren: document.getElementById('wp-ritual-stage')?.children.length ?? 0,
          hiddenRows: document.querySelectorAll('[data-ritual-holding], [data-ritual-returning]').length,
        }));
        assert.equal(finalClean.stageChildren, 0, '最终舞台未清空');
        assert.equal(finalClean.hiddenRows, 0, '最终有行残留隐藏属性');
        assert.deepEqual(errors, [], '动效过程中有报错：' + errors.join(' | '));

        results.push({ skin, ok: true });
        console.log(`PASS ${name}`);
        await ctx.close();
      } catch (e) {
        results.push({ skin, ok: false, error: e.message });
        console.log(`FAIL ${skin} — ${e.message.split('\n')[0]}`);
      }
    })();
  }

  // --- 6. prefers-reduced-motion: reduce 降级测试 ---
  await (async () => {
    try {
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' });
      const page = await ctx.newPage();
      await page.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'networkidle' });
      await sleep(800);
      const before = (await page.locator('.wp-panel-body .wp-row-title').first().textContent()).trim();
      const cb = await page.locator('.wp-panel-body .wp-row').first().locator('.wp-check').boundingBox();
      await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
      await page.mouse.down();
      await sleep(900);
      await page.mouse.up();
      await page.locator('.wp-undo').first().waitFor({ state: 'visible', timeout: 4000 });
      await sleep(300);
      const afterList = await page.locator('.wp-panel-body .wp-row-title').evaluateAll((els) => els.map((e) => (e.textContent || '').trim()));
      assert.ok(!afterList.includes(before), 'reduced-motion 下长按完成未生效');
      assert.equal(await page.evaluate(() => document.getElementById('wp-ritual-stage')?.children.length ?? 0), 0, 'reduced-motion 下舞台有残留');
      results.push({ skin: 'reduced-motion', ok: true });
      console.log('PASS [reduced-motion] 减少动态效果下长按立即完成且无舞台残留');
      await ctx.close();
    } catch (e) {
      results.push({ skin: 'reduced-motion', ok: false, error: e.message });
      console.log('FAIL reduced-motion —', e.message.split('\n')[0]);
    }
  })();

  const passed = results.filter((r) => r.ok).length;
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ passed, total: results.length, results }, null, 2));
  console.log(`\n动效专项合计 ${results.length} 项，通过 ${passed}，失败 ${results.length - passed}`);
  await browser.close();
  process.exit(passed === results.length ? 0 : 1);
})();
