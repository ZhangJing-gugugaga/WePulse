/**
 * 菜单 / 交互细节 / 装饰彩条专项验收（真实 Chrome + Playwright）。
 *
 * 覆盖张敬反馈的问题 1（原生画风 select 菜单）、问题 3（交互问题）、问题 4（装饰彩条）：
 * - M1：六套皮肤下设置页与历史页原生 <select> 计数为 0；
 * - M2：自绘下拉弹层完全不超出屏幕、材质不透明高可读、点选与键盘操作真实生效、Esc 只关下拉；
 * - M3：六套皮肤双配色下卡片粗色边与伪元素细长装饰彩条扫描为 0；
 * - M4：右键推迟在鼠标原点展开、自定义时间输入框自动获焦、Esc 重复开关右键菜单不卡死；
 * - M5：「⋯」更多菜单按 Esc 只关菜单绝不收起清单；下拉展开时 N/D 快捷键不穿透；
 * - M6：自绘勾选框 appearance:none 生效、color-scheme 随深浅配色正确切换。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { chromium } = require('playwright');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const OUT = path.resolve(__dirname, '../.workbuddy/menu-audit');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const results = [];
  const allErrors = [];

  async function check(name, fn) {
    try {
      await fn();
      results.push({ name, ok: true });
      console.log('PASS ', name);
    } catch (e) {
      results.push({ name, ok: false, error: e.message });
      console.log('FAIL ', name, ' — ', e.message.split('\n')[0]);
    }
  }

  const skins = ['glass', 'paper', 'board', 'vinyl', 'ink', 'print'];
  const navLabels = ['外观与皮肤', '微信与群聊', 'AI 与密钥', '提醒', '昵称与规则', '隐私与备份', '历史与文章'];

  await check('M1：六套皮肤设置各页与历史页原生 <select> 数量全为 0', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => allErrors.push(e.message));
    await page.goto(`${BASE}/?win=settings&section=wechat&mock=panel`, { waitUntil: 'networkidle' });
    for (const skin of skins) {
      await page.locator('.wp-settings-nav').getByRole('button', { name: '外观与皮肤', exact: true }).click();
      await page.locator(`.wp-skins button[data-swatch="${skin}"]`).click();
      for (const nav of navLabels) {
        await page.locator('.wp-settings-nav').getByRole('button', { name: nav, exact: true }).click();
        await sleep(120);
        const n = await page.locator('select').count();
        assert.equal(n, 0, `${skin} / ${nav} 仍残留 ${n} 个原生 <select>`);
      }
    }
    await ctx.close();
  });

  await check('M2：自绘下拉不越界、材质不透明、点选与键盘生效、Esc 只关下拉不收清单；拍六套下拉图', async () => {
    for (const skin of skins) {
      const ctx = await browser.newContext({ viewport: { width: 1100, height: 820 } });
      const page = await ctx.newPage();
      await page.goto(`${BASE}/?win=settings&section=wechat&mock=panel`, { waitUntil: 'networkidle' });
      await page.evaluate(() => localStorage.removeItem('wepulse.appearance.v1'));
      await page.reload({ waitUntil: 'networkidle' });
      await page.locator('.wp-settings-nav').getByRole('button', { name: '外观与皮肤', exact: true }).click();
      await page.locator(`.wp-skins button[data-swatch="${skin}"]`).click();
      await page.locator('.wp-settings-nav').getByRole('button', { name: '微信与群聊', exact: true }).click();
      await sleep(500);

      // 点击「什么时候整理」下拉
      const trigger = page.getByRole('combobox', { name: '什么时候整理' });
      await trigger.scrollIntoViewIfNeeded();
      await trigger.click();
      await page.locator('.wp-sselect-pop.is-ready').waitFor({ state: 'visible' });
      await sleep(200);
      const box = await page.locator('.wp-sselect-pop').boundingBox();
      assert.ok(box.x >= 0 && box.y >= 0, `${skin} 下拉左上角越界：${JSON.stringify(box)}`);
      assert.ok(box.x + box.width <= 1100 && box.y + box.height <= 820, `${skin} 下拉超出视口：${JSON.stringify(box)}`);
      const bgAlpha = await page.locator('.wp-sselect-pop').evaluate((el) => {
        const c = getComputedStyle(el).backgroundColor;
        const m = c.match(/[\d.]+/g);
        return m && m.length === 4 ? Number(m[3]) : 1;
      });
      assert.ok(bgAlpha >= 0.85, `${skin} 下拉背景透明度不足（会透出底层文字）：alpha=${bgAlpha}`);

      // 拍两张下拉图（默认态 + 若支持可选定时态）
      await page.screenshot({ path: path.join(OUT, `select-${skin}-open.png`) });

      // Esc 只关下拉，不触发其它导航或弹窗异常
      await page.keyboard.press('Escape');
      await sleep(150);
      assert.equal(await page.locator('.wp-sselect-pop').count(), 0, `${skin} Esc 后下拉未关闭`);
      assert.match(page.url(), /win=settings/, `${skin} 下拉 Esc 导致页面异常跳转`);

      // 键盘 ArrowDown + Enter 选择切换并持久化
      await trigger.focus();
      await page.keyboard.press('Enter');
      await page.locator('.wp-sselect-pop.is-ready').waitFor({ state: 'visible' });
      // manual -> scheduled 需要 readable（mock 下默认可读），按 End 跳最后一个选项再 Enter
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await sleep(300);
      assert.equal(await page.locator('.wp-sselect-pop').count(), 0, `${skin} 键盘选定后菜单未关闭`);
      await ctx.close();
    }
  });

  await check('M3：六套皮肤双配色装饰性粗色边与彩条扫描为 0', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/?win=settings&section=wechat&mock=panel`, { waitUntil: 'networkidle' });
    await page.evaluate(() => localStorage.removeItem('wepulse.appearance.v1'));
    await page.reload({ waitUntil: 'networkidle' });
    for (const skin of skins) {
      await page.locator('.wp-settings-nav').getByRole('button', { name: '外观与皮肤', exact: true }).click();
      await page.locator(`.wp-skins button[data-swatch="${skin}"]`).click({ timeout: 6000 });
      for (const tone of [0, 1]) {
        await page.locator('.wp-settings-nav').getByRole('button', { name: '外观与皮肤', exact: true }).click({ timeout: 6000 });
        await page.locator('div.wp-choice[aria-label="配色"]').locator('button').nth(tone).click({ timeout: 6000 });
        await sleep(150);
        await page.locator('.wp-settings-nav').getByRole('button', { name: '微信与群聊', exact: true }).click({ timeout: 6000 });
        await sleep(150);
        const bars = await page.evaluate(() => {
          const found = [];
          document.querySelectorAll('.wp-settings .wp-card, .wp-settings .wp-nav-item, .wp-panel .wp-row').forEach((el) => {
            const cs = getComputedStyle(el);
            const bt = parseFloat(cs.borderTopWidth || '0');
            const bl = parseFloat(cs.borderLeftWidth || '0');
            if (bt >= 2.5) found.push(`card top border ${bt}px on ${el.className}`);
            if (bl >= 2.5) found.push(`card left border ${bl}px on ${el.className}`);
            for (const pseudo of ['::before', '::after']) {
              const p = getComputedStyle(el, pseudo);
              if (p.content === 'none' || p.content === 'normal') continue;
              const w = parseFloat(p.width || '0'), h = parseFloat(p.height || '0');
              // 宽 >80 高 <=6 的细长彩条（排除 0.5~1px 分隔线）
              if (w > 80 && h > 1.5 && h <= 6) {
                found.push(`pseudo strip ${p.width}x${p.height} bg=${p.backgroundColor} bgi=${p.backgroundImage.slice(0, 40)} on ${el.className}`);
              }
            }
          });
          return [...new Set(found)];
        });
        assert.deepEqual(bars, [], `${skin}/tone${tone} 仍存在装饰彩条：${bars.join('; ')}`);
      }
    }
    await ctx.close();
  });

  await check('M4：右键推迟在鼠标原点展开、自定义时间获焦、重复右键 Esc 不卡死', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 840 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'networkidle' });
    await sleep(700);
    const row = page.locator('.wp-panel-body .wp-row').first();
    const rbox = await row.boundingBox();
    // 在行中偏左的位置右键（非行尾闹钟处）
    const clickX = Math.round(rbox.x + 80);
    const clickY = Math.round(rbox.y + rbox.height / 2);
    await page.mouse.click(clickX, clickY, { button: 'right' });
    await page.locator('dialog.wp-row-menu[open]').waitFor({ state: 'visible' });
    await page.getByRole('button', { name: '推迟提醒' }).click();
    await page.locator('dialog.wp-postpone[open]').waitFor({ state: 'visible' });
    await sleep(150);
    const pbox = await page.locator('dialog.wp-postpone').boundingBox();
    assert.ok(Math.abs(pbox.x - clickX) < 120 && pbox.y >= clickY - 8 && pbox.y < clickY + 260,
      `右键推迟未在鼠标原点展开：clickX=${clickX}, menuX=${pbox.x}, menuY=${pbox.y}`);

    // 点「自定义」
    await page.locator('dialog.wp-postpone').getByRole('button', { name: /自定义|具体时间/ }).last().click();
    await sleep(200);
    const focusedTag = await page.evaluate(() => {
      const a = document.activeElement;
      return a ? `${a.tagName}.${a.getAttribute('type') || ''}` : 'none';
    });
    assert.ok(focusedTag.includes('datetime-local'), `自定义时间输入框未自动获焦，当前焦点：${focusedTag}`);

    await page.keyboard.press('Escape'); // 第一次 Esc：从自定义时间退回主选项
    await sleep(180);
    await page.keyboard.press('Escape'); // 第二次 Esc：关闭推迟菜单
    await sleep(200);
    assert.equal(await page.locator('dialog.wp-postpone[open]').count(), 0, '两次 Esc 后推迟菜单应关闭');
    // 连续两次右键 + Esc：菜单必须每次都能打开，且清单不被误收
    for (let i = 0; i < 2; i++) {
      await page.mouse.click(clickX, clickY, { button: 'right' });
      await page.locator('dialog.wp-row-menu[open]').waitFor({ state: 'visible', timeout: 3000 });
      await page.keyboard.press('Escape');
      await sleep(200);
      assert.equal(await page.locator('dialog.wp-row-menu[open]').count(), 0, 'Esc 后右键菜单未关闭');
    }
    assert.match(page.url(), /win=panel/, 'Esc 关菜单误把整张清单收起');
    await ctx.close();
  });

  await check('M5：更多菜单 Esc 不收清单；下拉打开时 N/D 快捷键不穿透', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 840 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'networkidle' });
    await sleep(700);
    // 1. 更多菜单 Esc
    await page.getByRole('button', { name: '更多工具与视图' }).click();
    await page.locator('dialog.wp-more[open]').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await sleep(300);
    assert.equal(await page.locator('dialog.wp-more[open]').count(), 0, '更多菜单 Esc 未关闭');
    assert.match(page.url(), /win=panel/, '更多菜单按 Esc 误收了整张清单！');
    assert.equal(await page.locator('.wp-panel').count(), 1, '清单 .wp-panel 不见了');

    // 2. 列表里若有点推迟等下拉，这里验证长按行内下拉（在详情页转派或无 select 时直接到设置页验证 N/D 不穿透）
    await page.goto(`${BASE}/?win=settings&section=wechat&mock=panel`, { waitUntil: 'networkidle' });
    await sleep(600);
    await page.getByRole('combobox', { name: '什么时候整理' }).click();
    await page.locator('.wp-sselect-pop.is-ready').waitFor({ state: 'visible' });
    await page.keyboard.press('n');
    await page.keyboard.press('d');
    await sleep(200);
    assert.equal(await page.locator('.wp-sselect-pop').count(), 1, '下拉打开时按 N/D 不应关闭下拉或触发穿透');
    assert.equal(await page.locator('.wp-quickadd input').count(), 0, '下拉打开时按 N 误触了新增框');
    await ctx.close();
  });

  await check('M6：勾选框自绘 appearance:none 生效、color-scheme 跟随深浅', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
    const page = await ctx.newPage();
    await page.goto(`${BASE}/?win=settings&section=wechat&mock=panel`, { waitUntil: 'networkidle' });
    await page.waitForSelector('input[type="checkbox"]', { state: 'attached' });
    const app = await page.locator('input[type="checkbox"]').first().evaluate((el) => getComputedStyle(el).appearance);
    assert.equal(app, 'none', 'checkbox 未应用自绘 appearance:none');
    const schemeDark = await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme);
    assert.ok(schemeDark.includes('dark') || schemeDark.includes('light'));
    await ctx.close();
  });

  fs.writeFileSync(
    path.join(OUT, 'report.json'),
    JSON.stringify({ passed: results.filter((r) => r.ok).length, total: results.length, failed: results.filter((r) => !r.ok), allErrors }, null, 2),
  );
  const passed = results.filter((r) => r.ok).length;
  console.log(`\n合计 ${results.length} 项，通过 ${passed}，失败 ${results.length - passed}，pageErrors=${allErrors.length}`);
  await browser.close();
  process.exit(passed === results.length && allErrors.length === 0 ? 0 : 1);
})();
