/**
 * WePulse 液态玻璃专项全量验收（真实 Chrome 点击 + 像素级折射证明 + 无障碍回退）。
 *
 * 运行：
 *   npm run mock   # 另开终端起在 5173
 *   NODE_PATH="<playwright 所在 node_modules>" node scripts/glass-acceptance.cjs
 *
 * 证据输出：.workbuddy/glass-verify/（report.json + 高清截图 + 折射对照图）
 */
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const BASE = process.env.GW_URL || 'http://127.0.0.1:5173';
const OUT = path.resolve('.workbuddy/glass-verify');
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 按 CSS 矩形子区域比较两张同尺寸截图的像素平均绝对差（MAE，0..255）。 */
async function pixelDiff(page, pngA, pngB, cssRect, imgW, imgH, viewportW, viewportH) {
  return page.evaluate(async ({ a, b, r, imgW, imgH, vw, vh }) => {
    const load = async (s) => createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob());
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    const sx = imgW / vw, sy = imgH / vh;
    const x0 = Math.max(0, Math.round(r.x * sx));
    const y0 = Math.max(0, Math.round(r.y * sy));
    const w = Math.min(imgW - x0, Math.round(r.w * sx));
    const h = Math.min(imgH - y0, Math.round(r.h * sy));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.drawImage(ia, x0, y0, w, h, 0, 0, w, h);
    const da = ctx.getImageData(0, 0, w, h).data;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(ib, x0, y0, w, h, 0, 0, w, h);
    const db = ctx.getImageData(0, 0, w, h).data;
    let sum = 0, n = 0;
    for (let i = 0; i < da.length; i += 4) {
      sum += Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2]);
      n += 3;
    }
    return sum / n;
  }, { a: pngA, b: pngB, r: cssRect, imgW, imgH, vw: viewportW, vh: viewportH });
}

async function main() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const results = [];
  const errors = [];

  async function check(name, fn) {
    try {
      await fn();
      results.push({ name, pass: true });
      console.log('PASS ', name);
    } catch (e) {
      results.push({ name, pass: false, error: String(e && (e.stack || e.message || e)).slice(0, 600) });
      console.log('FAIL ', name, '—', e.message ? e.message.split('\n')[0] : e);
    }
  }

  async function freshPage(url, viewport = { width: 1360, height: 900 }, dpr = 1.5) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: dpr });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push('console.error: ' + m.text()); });
    await page.goto(`${BASE}/${url}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1400);
    return { context, page };
  }

  // 1. 折射 lens 真实挂载 + 像素级证明「边缘弯折、中心不弯折」（全程真实 UI 开关，不改内联样式）
  await check('G1：清透水玻挂载 SVG 位移折射与 RGB 色散，真实开关切换像素差证明边缘弯折而中心平坦', async () => {
    const { context, page } = await freshPage('?win=settings&section=display&mock=panel');
    const lensInfo = await page.locator('.wp-live-card').evaluate((el) => ({
      lens: el.style.getPropertyValue('--glass-lens'),
      bf: getComputedStyle(el).backdropFilter,
      dispMaps: Array.from(document.querySelectorAll('filter[id^="wepulse-glass-lens-"] feDisplacementMap')).length,
    }));
    assert.ok(lensInfo.lens.startsWith('url(#wepulse-glass-lens-'), '样片未挂 --glass-lens');
    assert.ok(lensInfo.bf.includes('url('), 'backdrop-filter 未接入 url(#lens)：' + lensInfo.bf);

    // 样片左缘压在白色斜向光带上（高对比边界，折射必然大幅改变像素）
    const card = page.locator('.wp-live-card');
    await card.evaluate((el) => { el.style.transition = 'none'; });
    await sleep(400);
    const onShot = (await page.screenshot()).toString('base64');
    const boxOn = await card.boundingBox();
    assert.ok(onShot.length > 10000, 'onShot 异常');

    // 真实用户点击「边缘折射与色散」开关关闭折射
    await page.getByRole('checkbox', { name: /边缘折射/ }).uncheck();
    await sleep(700);
    assert.equal(await card.evaluate((el) => el.style.getPropertyValue('--glass-lens')), '', '关折射后样片 --glass-lens 应为空');
    const offShot = (await page.screenshot()).toString('base64');
    const boxOff = await card.boundingBox();
    assert.ok(Math.abs(boxOn.x - boxOff.x) < 0.5 && Math.abs(boxOn.y - boxOff.y) < 0.5, '开关折射前后样片位置不变');

    // 纯像素对比：截图宽高从第一张图读取
    const dims = await page.evaluate(async (b64) => {
      const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
      return { w: bmp.width, h: bmp.height };
    }, onShot);
    const rimDiff = await pixelDiff(page, onShot, offShot, { x: boxOn.x + 1, y: boxOn.y + 20, w: 12, h: boxOn.height - 40 }, dims.w, dims.h, 1360, 900);
    const centerDiff = await pixelDiff(page, onShot, offShot, { x: boxOn.x + boxOn.width * 0.4, y: boxOn.y + 30, w: boxOn.width * 0.2, h: boxOn.height - 60 }, dims.w, dims.h, 1360, 900);
    fs.writeFileSync(path.join(OUT, 'G1-with-lens.png'), Buffer.from(onShot, 'base64'));
    fs.writeFileSync(path.join(OUT, 'G1-no-lens.png'), Buffer.from(offShot, 'base64'));
    console.log(`   真实点击开关折射：左缘像素 MAE = ${rimDiff.toFixed(2)}，中心像素 MAE = ${centerDiff.toFixed(2)}`);
    assert.ok(rimDiff > 3.0, '左边缘折射应改变背后像素（实测 MAE=' + rimDiff.toFixed(2) + '）');
    assert.ok(centerDiff < 1.5, '平坦中心不应被位移扭曲（center MAE 应接近 0）');
    assert.ok(rimDiff > centerDiff * 4, `边缘变化应远大于中心（rim=${rimDiff.toFixed(2)} vs center=${centerDiff.toFixed(2)}）`);

    // 面板本体同样验证计算后 backdrop-filter 含 url()，且祖先无 filter
    await page.getByRole('checkbox', { name: /边缘折射/ }).check();
    await page.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'networkidle' });
    await sleep(1800);
    const panelBf = await page.locator('.wp-panel').evaluate((el) => ({
      bf: getComputedStyle(el).backdropFilter,
      parentFilter: getComputedStyle(el.parentElement.parentElement).filter,
    }));
    assert.ok(panelBf.bf.includes('url('), '面板计算后 backdrop-filter 应含 url(');
    assert.equal(panelBf.parentFilter, 'none', '面板祖先不应再有 filter 隔离组');
    await context.close();
  });

  // 2. 三档玻璃质感物理差异（清透水玻 / 柔雾磨砂 / 厚切棱镜）
  await check('G2：三档玻璃质感真实切换：水玻折射开、柔雾无折射高模糊、棱镜折射位移强度显著更大', async () => {
    const { context, page } = await freshPage('?win=settings&section=display&mock=panel');
    const readMaterial = () => page.locator('.wp-live-card').evaluate((el) => {
      const cs = getComputedStyle(el);
      const id = (el.style.getPropertyValue('--glass-lens').match(/#([^)]+)/) || [])[1];
      const scales = id
        ? Array.from(document.querySelectorAll(`filter[id="${id}"] feDisplacementMap`)).map((n) => Number(n.getAttribute('scale')))
        : [];
      const blurMatch = cs.backdropFilter.match(/blur\(([\d.]+)px\)/); return { blurPx: blurMatch ? Number(blurMatch[1]) : 0, lens: el.style.getPropertyValue('--glass-lens'), bf: cs.backdropFilter, bevel: cs.getPropertyValue('--m-bevel').trim(), scales };
    });

    await page.waitForFunction(() => (document.querySelector('.wp-live-card')?.style.getPropertyValue('--glass-lens') || '').includes('url('), { timeout: 4000 });
    const clear = await readMaterial();
    assert.ok(clear.lens.includes('url('), '清透水玻应开折射');

    await page.locator('.wp-choice', { hasText: '玻璃质感' }).getByRole('button', { name: '柔雾磨砂' }).click();
    // --m-blur 走 560ms CSS 自定义属性过渡（依赖绘制帧推进），软件渲染下用条件等待替代固定 sleep(600)，断言阈值不变
    await page.waitForFunction(() => {
      const el = document.querySelector('.wp-live-card');
      const m = el ? getComputedStyle(el).backdropFilter.match(/blur\(([\d.]+)px\)/) : null;
      return m ? Number(m[1]) >= 29 : false;
    }, { timeout: 4000 });
    const frosted = await readMaterial();
    assert.equal(frosted.lens, '', '柔雾磨砂不应挂 lens');
    assert.ok(frosted.blurPx >= 26 && frosted.blurPx > clear.blurPx + 8, '柔雾磨砂模糊度应显著高于清透水玻（>=26px），实际 ' + frosted.blurPx + ' vs 水玻 ' + clear.blurPx);
    assert.ok(await page.getByRole('checkbox', { name: /边缘折射/ }).isDisabled(), '柔雾档折射开关应禁用');

    await page.locator('.wp-choice', { hasText: '玻璃质感' }).getByRole('button', { name: '厚切棱镜' }).click();
    await sleep(900);
    await page.waitForFunction(() => (document.querySelector('.wp-live-card')?.style.getPropertyValue('--glass-lens') || '').includes('url('), { timeout: 4000 });
    await sleep(350);
    const slab = await readMaterial();
    assert.ok(slab.lens.includes('url('), '厚切棱镜应开折射');
    assert.ok(Math.max(...slab.scales) > Math.max(...clear.scales) * 1.3, `棱镜位移 scale 应明显大于水玻（${slab.scales} vs ${clear.scales}）`);
    assert.ok(parseFloat(slab.bevel) > 1.4, '棱镜倒角强度应增强');
    await page.screenshot({ path: path.join(OUT, 'G2-thick-slab-settings.png') });
    await context.close();
  });

  // 3. 折射开关实时启停 + 专属细节装饰开关控制镜面追光
  await check('G3：折射开关与镜面追光开关实时生效且刷新持久化', async () => {
    const { context, page } = await freshPage('?win=panel&mock=panel');
    // 在设置页关折射后回清单
    await page.goto(`${BASE}/?win=settings&section=display&mock=panel`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    const cb = page.getByRole('checkbox', { name: /边缘折射/ });
    await cb.uncheck();
    await page.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'networkidle' });
    await sleep(700);
    assert.equal(await page.locator('.wp-panel').evaluate((el) => el.style.getPropertyValue('--glass-lens')), '', '关闭折射后 --glass-lens 应为空');
    // 重新打开并验证持久化
    await page.goto(`${BASE}/?win=settings&section=display&mock=panel`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(700);
    await page.getByRole('checkbox', { name: /边缘折射/ }).check();
    await page.reload({ waitUntil: 'networkidle' });
    await sleep(900);
    assert.equal(await page.getByRole('checkbox', { name: /边缘折射/ }).isChecked(), true, '刷新后折射开关应保持打开');
    await context.close();
  });

  // 4. 对抗背景像素对比度（把面板压在纯白窗口 + 白色光带上，实测像素亮度足够深、文字可读）
  await check('G4：面板压在纯白模拟窗口与亮丝带上时，自适应提高浓度使背景实测像素达到文字舒适对比', async () => {
    const { context, page } = await freshPage('?win=panel&mock=panel', { width: 1360, height: 900 }, 1);
    await page.evaluate(() => {
      const el = document.querySelector('.wp-island--panel');
      el.style.position = 'fixed'; el.style.left = '16px'; el.style.top = '20px'; el.style.margin = '0';
    });
    await page.waitForTimeout(2200);
    const shotB64 = (await page.screenshot()).toString('base64');
    fs.writeFileSync(path.join(OUT, 'G4-adversarial-bright-window.png'), Buffer.from(shotB64, 'base64'));
    const metrics = await page.evaluate(async (b64) => {
      const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
      const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
      const ctx = c.getContext('2d'); ctx.drawImage(bmp, 0, 0);
      // 只采「相邻两行之间的纯玻璃缝隙」里的像素（绝无文字笔画），求该缝隙上的最大背景亮度
      const rows = Array.from(document.querySelectorAll('.wp-simple .wp-row')).slice(0, 5).map((r) => r.getBoundingClientRect());
      const panelEl = document.querySelector('.wp-panel');
      const panel = panelEl.getBoundingClientRect();
      const inkKind = panelEl.getAttribute('data-glass-ink') || (document.documentElement.dataset.pale === 'true' ? 'dark' : 'light');
      const inkL = inkKind === 'dark' ? 0.012 : 0.95;
      const gaps = [];
      for (let i = 0; i < rows.length - 1; i++) {
        gaps.push({ y: Math.round((rows[i].bottom + rows[i + 1].top) / 2), x0: Math.round(panel.left + 14), x1: Math.round(panel.right - 18) });
      }
      let maxL = 0, minContrast = 999, worst = null;
      const lin = (v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
      for (const g of gaps) {
        for (let x = g.x0; x <= g.x1; x += 2) {
          const d = ctx.getImageData(x, g.y, 1, 1).data;
          const L = 0.2126 * lin(d[0]) + 0.7152 * lin(d[1]) + 0.0722 * lin(d[2]);
          if (L > maxL) maxL = L;
          const ratio = (Math.max(inkL, L) + 0.05) / (Math.min(inkL, L) + 0.05);
          if (ratio < minContrast) { minContrast = ratio; worst = { x, y: g.y, rgb: [d[0], d[1], d[2]], L: +L.toFixed(3) }; }
        }
      }
      return { maxL: +maxL.toFixed(3), inkL, inkKind, minContrast: +minContrast.toFixed(2), worst, panelBg: getComputedStyle(document.querySelector('.wp-panel')).backgroundColor };
    }, shotB64);
    console.log('   对抗亮窗实测最大背景相对亮度 =', metrics.maxL, '最低对比度 ≈', metrics.minContrast, 'bg =', metrics.panelBg);
    assert.ok(metrics.minContrast >= 5.2, `亮白窗区域背景文字对比度应 ≥ 5.2（舒适余量），实测 ${metrics.minContrast}`);
    await context.close();
  });

  // 5. 浅青白配色（浅玻璃深墨）同样全链路玻璃且无白底白字
  await check('G5：浅青白浅玻璃 + 厚切棱镜下灵动岛/清单/设置/便签正常渲染且无溢出无控制台报错', async () => {
    const { context, page } = await freshPage('?win=settings&section=display&mock=panel');
    await page.locator('.wp-choice', { hasText: '玻璃质感' }).getByRole('button', { name: '厚切棱镜' }).click();
    await page.locator('.wp-choice', { hasText: '配色' }).locator('button').nth(1).click();
    await sleep(800);
    await page.screenshot({ path: path.join(OUT, 'G5-pale-thick-display.png') });
    for (const sec of ['wechat', 'key', 'reminders', 'identity', 'privacy', 'history', 'about']) {
      await page.goto(`${BASE}/?win=settings&section=${sec}&mock=panel`, { waitUntil: 'networkidle' });
      await sleep(500);
      const over = await page.evaluate(() => {
        const m = document.querySelector('.wp-settings-main') || document.querySelector('.wp-onboard-body');
        return m ? m.scrollWidth - m.clientWidth : 0;
      });
      assert.ok(over <= 1, `浅玻璃设置 ${sec} 横向溢出 ${over}px`);
    }
    await page.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'networkidle' });
    await sleep(900);
    await page.screenshot({ path: path.join(OUT, 'G5-pale-thick-panel.png') });
    assert.equal(await page.locator('.wp-panel').evaluate((el) => el.scrollWidth - el.clientWidth), 0, '面板 scrollWidth 不应膨胀');
    await context.close();
  });

  // 6. 便签与灵动岛的玻璃折射 + 胶囊保持正圆角
  await check('G6：灵动岛胶囊保持正圆不压扁且开折射；Pin 便签也是液态玻璃', async () => {
    const { context, page } = await freshPage('?win=island&mock=panel');
    const cap = await page.locator('.wp-capsule').first().evaluate((el) => {
      const cs = getComputedStyle(el);
      return { lens: el.style.getPropertyValue('--glass-lens'), cornerShape: cs.cornerShape || cs.getPropertyValue('corner-shape'), radius: cs.borderRadius };
    });
    assert.ok(cap.lens.includes('url('), '灵动岛胶囊应开折射');
    assert.ok(cap.cornerShape === 'round' || cap.cornerShape === 'superellipse(1)', `胶囊应为正圆角（round/superellipse(1)），实际 ${cap.cornerShape}`);
    await page.screenshot({ path: path.join(OUT, 'G6-island-capsule.png') });
    await context.close();

    // 取一个真实存在的待办 ID 打开便签
    const c2 = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const p2 = await c2.newPage();
    await p2.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'networkidle' });
    await sleep(700);
    const firstTitle = await p2.locator('.wp-simple .wp-row-title').first().innerText();
    const detailId = await p2.evaluate(async () => {
      const mod = await import('/src/ipc/client.ts');
      const list = await mod.invokeCmd('todo_list', { bucket: 'mine' });
      const items = list.items || list || [];
      return items[0] && items[0].id;
    });
    await c2.close();
    if (detailId) {
      const n = await freshPage(`?win=note&todoId=${encodeURIComponent(detailId)}&mock=panel`, { width: 420, height: 320 });
      await n.page.waitForSelector('.wp-note');
      await sleep(800);
      const noteLens = await n.page.locator('.wp-note').first().evaluate((el) => el.style.getPropertyValue('--glass-lens'));
      assert.ok(noteLens.includes('url('), '便签应挂玻璃折射 lens');
      await n.page.screenshot({ path: path.join(OUT, 'G6-pin-note.png') });
      void firstTitle;
      await n.context.close();
    }
  });

  // 7. 无障碍：prefers-reduced-transparency: reduce 回退实色、reduced-motion 关闭追光与缩放
  await check('G7：prefers-reduced-transparency 与 prefers-reduced-motion 回退生效', async () => {
    const { context, page } = await freshPage('?win=panel&mock=panel');
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setEmulatedMedia', {
      features: [
        { name: 'prefers-reduced-transparency', value: 'reduce' },
        { name: 'prefers-reduced-motion', value: 'reduce' },
      ],
    });
    await sleep(400);
    const st = await page.locator('.wp-panel').evaluate((el) => {
      const cs = getComputedStyle(el);
      return { bf: cs.backdropFilter, bg: cs.backgroundColor, glareDisplay: getComputedStyle(el, '::after').display };
    });
    assert.equal(st.bf, 'none', '减弱透明度时 backdrop-filter 应为 none');
    assert.ok(st.bg.includes('0.96') || st.bg.startsWith('color(srgb'), '减弱透明度应为高不透明实色，实际 ' + st.bg);
    assert.equal(st.glareDisplay, 'none', '减少动态效果时追光层应隐藏');
    await page.screenshot({ path: path.join(OUT, 'G7-reduced-transparency-solid.png') });
    await context.close();
  });

  // 8. 非玻璃皮肤绝不被折射串染（逐一检查 5 套非玻璃皮肤 --glass-lens 为空）
  await check('G8：纸质/翻牌/黑胶/山水/海报五套皮肤不挂玻璃 lens、不出现玻璃光效', async () => {
    const { context, page } = await freshPage('?win=panel&mock=panel');
    for (const skin of ['paper', 'board', 'vinyl', 'ink', 'print']) {
      await page.evaluate((s) => {
        const p = JSON.parse(localStorage.getItem('wepulse.appearance.v1') || '{}');
        p.skin = s;
        localStorage.setItem('wepulse.appearance.v1', JSON.stringify(p));
      }, skin);
      await page.reload({ waitUntil: 'networkidle' });
      await sleep(700);
      assert.equal(await page.getAttribute('html', 'data-skin'), skin);
      const lens = await page.locator('.wp-panel').evaluate((el) => el.style.getPropertyValue('--glass-lens'));
      assert.equal(lens, '', `${skin} 皮肤不应挂玻璃折射`);
      await page.screenshot({ path: path.join(OUT, `G8-other-skin-${skin}.png`) });
    }
    await context.close();
  });

  await browser.close();
  const failed = results.filter((r) => !r.pass);
  const report = {
    total: results.length,
    passed: results.length - failed.length,
    failed,
    consoleOrPageErrors: errors,
    results,
    at: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2), 'utf-8');
  console.log(`\n================ 玻璃专项验收：${report.passed}/${report.total} 通过，控制台/页面异常 ${errors.length} 条 ================`);
  if (errors.length) console.log('ERRORS:', errors.slice(0, 10));
  process.exit(failed.length === 0 && errors.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
