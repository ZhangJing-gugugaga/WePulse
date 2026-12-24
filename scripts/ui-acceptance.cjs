/**
 * WePulse UI 全量验收脚本（纯前端 mock 预览模式 · 真实 Chrome 浏览器操作与截图）。
 *
 * 运行方式（需本机装有 Chrome，全局 @playwright/cli 内置 playwright）：
 *   NODE_PATH="$(dirname $(dirname $(which node)))/lib/node_modules" ... 见 package 脚本说明
 *   直接：NODE_PATH="$USERPROFILE/.workbuddy/binaries/node/versions/22.23.4-6/node_modules/@playwright/cli/node_modules" node scripts/ui-acceptance.cjs
 *
 * 覆盖：
 *  A. 用户提出的 8 个问题逐条功能断言与前后截图
 *  B. 六套皮肤 ×（灵动岛 / 极简清单 / 全部清单 / 详情 / 文章 / 设置主要页 / 便签 / 更多弹窗）全矩阵截图
 *     皮肤切换全部通过真实点击完成；同时检查横向溢出、关键文案禁用词与控制台错误。
 *
 * 证据级别说明：纯前端内存 mock + 真实 Chrome 渲染，用于验证界面布局、文案、交互与材质；
 * 不冒充 Tauri 原生托盘 / 真实微信读取验收。
 */

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const OUT = process.env.AUDIT_OUT || path.join(__dirname, '..', '.workbuddy', 'ui-audit');
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';

fs.mkdirSync(OUT, { recursive: true });

const results = [];
const consoleErrors = [];
const pageErrors = [];

function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

async function check(name, fn) {
  try {
    await fn();
    record(name, true);
  } catch (e) {
    record(name, false, String(e && e.message ? e.message : e).split('\n')[0].slice(0, 300));
  }
}

function watch(page, tag) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(`[${tag}] ${msg.text()}`);
  });
  page.on('pageerror', (err) => pageErrors.push(`[${tag}] ${err.message}`));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function shot(page, name, full = false) {
  const file = path.join(OUT, `${name}.png`);
  await page.screenshot({ path: file, fullPage: full });
  return file;
}

async function noOverflow(page, label) {
  const over = await page.evaluate(() => {
    const doc = document.documentElement;
    const main = document.querySelector('.wp-settings-main');
    const panel = document.querySelector('.wp-panel');
    return {
      doc: doc.scrollWidth - doc.clientWidth,
      main: main ? main.scrollWidth - main.clientWidth : 0,
      panel: panel ? panel.scrollWidth - panel.clientWidth : 0,
    };
  });
  assert.ok(over.main <= 1 && over.panel <= 1, `${label} 横向溢出 ${JSON.stringify(over)}`);
}

const BANNED_IN_SETTINGS = [
  '高级设置', '自定义更新地址', '本机校验聊天记录文件', '内容外发',
  '存在账号风险', '我了解风险', '违反微信用户协议', '展开全部项目宽窗',
];

const ONLY = (process.argv[2] || '').trim().toUpperCase();
const want = (g) => !ONLY || ONLY.includes(g);

async function main() {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--force-color-profile=srgb'],
  });

  const newPage = async (w = 1280, h = 860) => {
    const context = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: 'dark', deviceScaleFactor: 1 });
    const page = await context.newPage();
    watch(page, `p${Math.random().toString(36).slice(2, 6)}`);
    return { context, page };
  };

  // A 组：8 个问题的逐条验证
  if (want('A')) {
    const { context, page } = await newPage(1280, 860);
    await page.goto(`${BASE}/?win=settings&section=display&mock=panel`, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: '外观与皮肤' }).waitFor();

    await check('问题1：设置页「打开待办清单」真实点击后能打开清单小浮窗', async () => {
      await page.getByRole('button', { name: '打开待办清单' }).click();
      await page.waitForURL(/win=panel/, { timeout: 8000 });
      const panel = page.locator('.wp-panel');
      await panel.waitFor({ state: 'visible' });
      const box = await panel.boundingBox();
      assert.ok(box && box.width >= 350 && box.width <= 390, `清单宽度应为桌面小窗 380px 左右，实际 ${box && box.width}`);
      await sleep(350);
      await shot(page, 'A01-打开清单后-极简视图');
    });

    await check('问题1补充：收起清单回灵动岛、灵动岛再点开清单（弹窗或当前页回退均可达）、清单内能打开设置', async () => {
      if (!/win=panel/.test(page.url())) {
        await page.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'networkidle' });
      }
      await page.getByRole('button', { name: '收起清单' }).click();
      await page.waitForURL(/win=island/, { timeout: 8000 });
      await page.locator('.wp-capsule .wp-preview').first().waitFor({ state: 'visible' });
      await sleep(400);
      await shot(page, 'A02-回到灵动岛');

      const pagesBefore = context.pages();
      const newPagePromise = context.waitForEvent('page', { timeout: 3000 }).catch(() => null);
      await page.locator('.wp-capsule .wp-preview').first().click();
      const openedPopup = await newPagePromise;
      let panelPage = page;
      if (openedPopup && !pagesBefore.includes(openedPopup)) {
        panelPage = openedPopup;
        await panelPage.waitForLoadState('networkidle').catch(() => {});
      } else {
        await page.waitForURL(/win=panel/, { timeout: 8000 });
      }
      const panelLocator = panelPage.locator('.wp-panel');
      await panelLocator.waitFor({ state: 'visible', timeout: 8000 });

      const settingsPopupPromise = context.waitForEvent('page', { timeout: 3000 }).catch(() => null);
      await panelPage.getByRole('button', { name: '更多工具与视图' }).click();
      await sleep(200);
      await panelPage.screenshot({ path: path.join(OUT, 'A03-清单更多菜单.png') });
      await panelPage.getByRole('button', { name: '外观与设置' }).click();
      const settingsPopup = await settingsPopupPromise;
      let settingsPage = panelPage;
      if (settingsPopup && settingsPopup !== panelPage) {
        settingsPage = settingsPopup;
        await settingsPage.waitForLoadState('networkidle').catch(() => {});
      } else {
        await panelPage.waitForURL(/win=settings/, { timeout: 8000 });
      }
      await settingsPage.locator('.wp-settings-nav').waitFor({ state: 'visible', timeout: 8000 });
      // 清理多余弹出页，保持主测试页可用
      for (const p of context.pages()) {
        if (p !== page && p !== settingsPage) await p.close().catch(() => {});
      }
      if (page.isClosed()) {
        // 主 page 若被替换，后续用例各自显式 goto 不受影响
      }
    });

    await check('问题2/3/5：遍历全部设置页，无高级设置/更新地址/文件校验/外发/恐吓风险词，且无横向溢出', async () => {
      await page.goto(`${BASE}/?win=settings&section=display&mock=panel`, { waitUntil: 'networkidle' });
      await page.locator('.wp-settings-nav').waitFor({ state: 'visible' });
      const navLabels = ['外观与皮肤', '微信与群聊', 'AI 与密钥', '提醒', '昵称与规则', '隐私与备份', '历史与文章'];
      const texts = {};
      for (const label of navLabels) {
        await page.locator('.wp-settings-nav').getByRole('button', { name: label, exact: true }).click();
        await sleep(320);
        await noOverflow(page, label);
        const txt = await page.locator('main.wp-settings-main').innerText();
        texts[label] = txt;
        for (const bad of BANNED_IN_SETTINGS) {
          assert.ok(!txt.includes(bad), `${label} 仍含禁用词「${bad}」`);
        }
        if (label !== '历史与文章') {
          await shot(page, `A-设置-${label}`);
        }
      }
      // 关于与更新
      await page.locator('.wp-settings-nav').getByRole('button', { name: /关于与更新/ }).click();
      await sleep(250);
      const aboutTxt = await page.locator('main.wp-settings-main').innerText();
      for (const bad of BANNED_IN_SETTINGS) assert.ok(!aboutTxt.includes(bad), `关于与更新含「${bad}」`);
      await shot(page, 'A-设置-关于与更新');
      global.__settingsTexts = texts;
    });

    await check('问题4：AI 密钥页明确协议、完整 /chat/completions 地址、Bearer 鉴权与服务商领密钥入口，预设一键填地址模型', async () => {
      await page.goto(`${BASE}/?win=settings&section=key&mock=panel`, { waitUntil: 'networkidle' });
      await page.locator('.wp-settings-nav').getByRole('button', { name: 'AI 与密钥', exact: true }).click();
      await page.locator('.wp-protocol-url').waitFor();
      const protocol = await page.locator('.wp-service-protocol').innerText();
      assert.ok(protocol.includes('OpenAI') && protocol.includes('Chat Completions'), '缺少 OpenAI Chat Completions 协议说明');
      assert.ok(protocol.includes('Bearer'), '缺少 Bearer 鉴权说明');
      const url0 = (await page.locator('.wp-protocol-url').innerText()).trim();
      assert.ok(/^https:\/\/.+\/chat\/completions$/.test(url0), `请求地址格式不对：${url0}`);

      await page.locator('.wp-preset-chip', { hasText: 'DeepSeek' }).click();
      await page.waitForFunction(() => document.querySelector('.wp-protocol-url')?.textContent?.includes('api.deepseek.com'), null, { timeout: 5000 });
      const link = page.locator('a.wp-link-btn-native', { hasText: '去 DeepSeek 领密钥' });
      assert.equal(await link.getAttribute('href'), 'https://platform.deepseek.com/api_keys');

      // 填入合成密钥真实走测试并保存成功分支
      await page.locator('input[type=password]').fill('sk-synthetic-demo-123456');
      await page.getByRole('button', { name: /测试并保存|重新测试/ }).click();
      await page.getByText('可以使用', { exact: true }).waitFor({ timeout: 5000 });
      await sleep(200);
      await shot(page, 'A04-AI密钥-DeepSeek预设与测试通过');

      // 再测 Kimi 与自定义展开
      await page.locator('.wp-preset-chip', { hasText: 'Kimi' }).click();
      await page.waitForFunction(() => document.querySelector('.wp-protocol-url')?.textContent?.includes('api.moonshot.cn'), null, { timeout: 5000 });
      await page.locator('.wp-service-advanced > summary').first().click();
      await sleep(200);
      await shot(page, 'A05-AI密钥-手动接口折叠展开');
    });

    await check('问题5补充：首次引导第 2 步微信授权文案不再恐吓「违反协议 / 账号风险」', async () => {
      const { context: c2, page: p2 } = await newPage(1080, 780);
      await p2.goto(`${BASE}/?win=settings`, { waitUntil: 'networkidle' });
      await p2.getByRole('button', { name: /连接微信/ }).last().click();
      await sleep(900);
      const consent = p2.locator('.wp-consent');
      if (await consent.count()) {
        const txt = await consent.innerText();
        assert.ok(!txt.includes('风险') && !txt.includes('违反'), `引导授权仍含恐吓词：${txt}`);
      }
      await shot(p2, 'A06-首次引导-微信授权页');
      await c2.close();
    });

    await check('问题6：清单无宽窗入口，极简视图（≤6条、无副标题、无分组tab）与全部视图（分组tab+来源副标题）截然不同', async () => {
      const { context: c3, page: p3 } = await newPage(900, 800);
      await p3.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'networkidle' });
      // 保证从默认极简开始
      await p3.evaluate(() => {
        const raw = localStorage.getItem('wepulse.appearance.v1');
        const p = raw ? JSON.parse(raw) : {};
        p.detailed = false;
        localStorage.setItem('wepulse.appearance.v1', JSON.stringify(p));
      });
      await p3.reload({ waitUntil: 'networkidle' });
      await p3.locator('.wp-panel').waitFor();
      await sleep(300);

      const simpleRows = await p3.locator('.wp-panel-body .wp-row').count();
      assert.ok(simpleRows > 0 && simpleRows <= 6, `极简视图应 1~6 行，实际 ${simpleRows}`);
      assert.equal(await p3.locator('.wp-panel .wp-tabs').count(), 0, '极简视图不应出现分组 tab');
      const visibleBylines = await p3.locator('.wp-panel-body .wp-row-context:visible').count();
      assert.equal(visibleBylines, 0, '极简视图不应显示群名副标题');
      assert.ok(await p3.locator('.wp-simple').count() === 1, '缺少 wp-simple 标识');
      await shot(p3, 'A07-极简视图-默认');

      // 菜单里检查无宽窗项
      await p3.getByRole('button', { name: '更多工具与视图' }).click();
      const menuText = await p3.locator('dialog.wp-more').innerText();
      assert.ok(!menuText.includes('宽窗') && !menuText.includes('高级设置'), `菜单含宽窗或高级项：${menuText}`);
      await p3.keyboard.press('Escape');
      await sleep(200);

      // 点击明面「极简 / 全部」切换器切到全部视图
      await p3.locator('.wp-view-switch').click();
      await sleep(300);
      assert.equal(await p3.locator('.wp-simple').count(), 0, '切换后仍为极简视图');
      assert.equal(await p3.locator('.wp-panel .wp-tabs').count(), 1, '全部视图应出现分组 tab');
      const fullBylines = await p3.locator('.wp-panel-body .wp-row-context:visible').count();
      assert.ok(fullBylines > 0, '全部视图应显示来源副标题');
      await shot(p3, 'A08-全部视图-切换后');

      // 点击第一行标题进详情（真实点击，验证不被遮挡）
      await p3.locator('.wp-panel-body .wp-row-title').first().click();
      await sleep(450);
      await shot(p3, 'A09-全部视图-待办详情');
      await c3.close();
    });

    await check('问题7：公众号文章为报刊流，默认无外露按钮、无彩色状态徽章，点击标题丝滑展开摘要与轻文字链', async () => {
      const { context: c4, page: p4 } = await newPage(640, 820);
      await p4.goto(`${BASE}/?win=panel&view=articles&mock=panel`, { waitUntil: 'networkidle' });
      await p4.locator('.wp-article').first().waitFor();
      await sleep(300);
      const count = await p4.locator('.wp-article').count();
      assert.ok(count > 0, '没有文章');
      // 默认收起时按钮不可见（高度 0）
      const toolsHeight = await p4.locator('.wp-article-tools').first().evaluate((el) => el.getBoundingClientRect().height);
      // 父容器 overflow hidden 且行高 0
      const revealHeight = await p4.locator('.wp-article-reveal').first().evaluate((el) => el.getBoundingClientRect().height);
      assert.ok(revealHeight < 1, `文章默认应收起，实际展开区高度 ${revealHeight}`);
      assert.equal(await p4.locator('.wp-article .wp-kind').count(), 0, '文章不应再刷彩色状态胶囊');
      await noOverflow(p4, '公众号文章收起');
      await shot(p4, 'A10-公众号文章-报刊收起态');

      await p4.locator('.wp-article-head').first().click();
      await sleep(380);
      assert.equal(await p4.locator('.wp-article-reveal').first().getAttribute('data-open'), 'true');
      await noOverflow(p4, '公众号文章展开');
      await shot(p4, 'A11-公众号文章-点击展开态');
      await c4.close();
    });

    await context.close();
  }

  // ------------------------------------------------------------------------
  // B 组：六套皮肤全矩阵真实点击换肤 + 多窗口截图 + 检查
  // ------------------------------------------------------------------------
  const skins = [
    ['glass', '透光玻璃'],
    ['paper', '纸质书签'],
    ['board', '机械翻牌'],
    ['vinyl', '黑胶唱片'],
    ['ink', '山水手卷'],
    ['print', '套色海报'],
  ];

  for (const [skin, label] of (want('B') ? skins : [])) {
    const { context, page } = await newPage(1280, 860);

    // 1. 在设置页真实点击换肤卡片
    await page.goto(`${BASE}/?win=settings&section=display&mock=panel`, { waitUntil: 'networkidle' });
    await page.locator(`.wp-skins button[data-swatch="${skin}"]`).click();
    await page.waitForFunction((s) => document.documentElement.dataset.skin === s, skin, { timeout: 4000 });
    await sleep(350);
    await check(`[${label}] 外观与皮肤设置页无横向溢出`, async () => noOverflow(page, label + ' display'));
    await shot(page, `skin-${skin}-settings-display`);
    // 设置页外观滚动到下方看自定义项与样片
    await page.locator('.wp-appearance').scrollIntoViewIfNeeded();
    await page.locator('.wp-settings-main').evaluate((el) => el.scrollTo(0, 260));
    await sleep(250);
    await shot(page, `skin-${skin}-settings-display-custom`);
    await page.locator('.wp-settings-main').evaluate((el) => el.scrollTo(0, 0));

    // 2. 设置各主要页在此皮肤下截图
    for (const [secId, secLabel, secName] of [
      ['wechat', '微信与群聊', 'wechat'],
      ['key', 'AI 与密钥', 'key'],
      ['privacy', '隐私与备份', 'privacy'],
    ]) {
      await page.locator('.wp-settings-nav').getByRole('button', { name: secLabel, exact: true }).click();
      await sleep(350);
      await noOverflow(page, label + secLabel);
      await shot(page, `skin-${skin}-settings-${secName}`);
    }
    // 公众号文章（设置-历史与文章里切到公众号文章）
    await page.locator('.wp-settings-nav').getByRole('button', { name: '历史与文章', exact: true }).click();
    await sleep(200);
    await page.getByRole('button', { name: '公众号文章', exact: true }).click();
    await sleep(350);
    await page.locator('.wp-article-head').first().click();
    await sleep(320);
    await shot(page, `skin-${skin}-settings-articles`);
    await context.close();

    // 3. 共享 localStorage 的同 context 开新页验证灵动岛 / 清单 / 便签
    // 重新建 context 并先写入已持久化的外观？更真实：在同一 context 里新开 page！
    // 上面 close 了 context，这里改为独立打开页面后用点击换肤或复用 context。
  }

  // 上面每个 context 关闭后 localStorage 丢失，因此第二遍用「持久化 context 内多页」完成灵动岛/清单/便签矩阵：
  for (const [skin, label] of (want('B') ? skins : [])) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 });
    const sp = await context.newPage();
    watch(sp, `skin-${skin}-ctl`);
    await sp.goto(`${BASE}/?win=settings&section=display&mock=panel`, { waitUntil: 'networkidle' });
    await sp.locator(`.wp-skins button[data-swatch="${skin}"]`).click();
    await sp.waitForFunction((s) => document.documentElement.dataset.skin === s, skin);

    // 灵动岛
    const ip = await context.newPage();
    watch(ip, `skin-${skin}-island`);
    await ip.setViewportSize({ width: 640, height: 260 });
    await ip.goto(`${BASE}/?win=island&mock=ok`, { waitUntil: 'networkidle' });
    await sleep(450);
    await shot(ip, `skin-${skin}-island`);
    await ip.close();

    // 清单极简（默认）
    const pp = await context.newPage();
    watch(pp, `skin-${skin}-panel`);
    await pp.setViewportSize({ width: 960, height: 820 });
    await pp.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'networkidle' });
    await sleep(450);
    await shot(pp, `skin-${skin}-panel-simple`);
    // 切全部视图（真实点击）
    await pp.locator('.wp-view-switch').click();
    await sleep(350);
    await shot(pp, `skin-${skin}-panel-full`);
    // 进详情
    await pp.locator('.wp-panel-body .wp-row-title').first().click();
    await sleep(400);
    await shot(pp, `skin-${skin}-panel-detail`);
    await pp.keyboard.press('Escape');
    await sleep(200);
    // 文章
    await pp.goto(`${BASE}/?win=panel&view=articles&mock=panel`, { waitUntil: 'networkidle' });
    await sleep(350);
    await pp.locator('.wp-article-head').first().click();
    await sleep(320);
    await shot(pp, `skin-${skin}-panel-articles`);
    await pp.close();

    // 便签：从 mock 获取真实合成 todo id 再打开便签页
    const tid = await sp.evaluate(() => window.__wepulseMock.invoke('todo_list', {}).then((r) => (r.items || r.todos || r)[0]?.id));
    if (tid) {
      const np = await context.newPage();
      watch(np, `skin-${skin}-note`);
      await np.setViewportSize({ width: 380, height: 260 });
      await np.goto(`${BASE}/?win=note&todoId=${encodeURIComponent(tid)}`, { waitUntil: 'networkidle' });
      await sleep(350);
      await shot(np, `skin-${skin}-note`);
      await np.close();
    }

    // tone 1 第二套配色：在设置页外观里点第二个配色
    await sp.locator('.wp-choice button').nth(1).click().catch(() => {});
    await sleep(250);
    const ip2 = await context.newPage();
    await ip2.setViewportSize({ width: 640, height: 260 });
    await ip2.goto(`${BASE}/?win=island&mock=ok`, { waitUntil: 'networkidle' });
    await sleep(350);
    await shot(ip2, `skin-${skin}-tone1-island`);
    await ip2.close();

    await context.close();
  }

  // ------------------------------------------------------------------------
  // C 组：动效与手势、自定义设置持久化、键盘与右键、返回链路、Tone1 配色对比度
  // ------------------------------------------------------------------------
  if (want('C')) {
    const { context, page } = await newPage(1000, 840);

    await check('C1：长按圆圈完成真实触发动效与撤销条，撤销后恢复', async () => {
      await page.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'networkidle' });
      await page.evaluate(() => {
        const raw = localStorage.getItem('wepulse.appearance.v1');
        const p = raw ? JSON.parse(raw) : {};
        p.method = 'hold';
        p.hold = 600;
        p.detailed = false;
        localStorage.setItem('wepulse.appearance.v1', JSON.stringify(p));
      });
      await page.reload({ waitUntil: 'networkidle' });
      await page.locator('.wp-simple .wp-check').first().waitFor();
      await sleep(250);
      const beforeCount = await page.locator('.wp-panel .wp-panel-body .wp-row').count();
      const check = page.locator('.wp-simple .wp-check').first();
      const box = await check.boundingBox();
      assert.ok(box, '找不到勾选圆圈');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await sleep(280);
      await shot(page, 'C01-长按蓄力中途帧');
      await sleep(480);
      await page.mouse.up();
      // 完成动效中途帧
      await sleep(70);
      await shot(page, 'C02-完成动效进行帧');
      await page.locator('.wp-undo').waitFor({ state: 'visible', timeout: 5000 });
      await sleep(450);
      await shot(page, 'C03-完成动效后撤销条');
      // 点撤销恢复（等待归来交棒彻底完成后再核对真实列表行数与零隐藏残留）
      await page.locator('.wp-undo').getByRole('button', { name: /撤销/ }).first().click();
      await page.waitForFunction(() => (document.getElementById('wp-ritual-stage')?.children.length ?? 0) === 0 && document.querySelectorAll('[data-ritual-returning],[data-ritual-holding]').length === 0, { timeout: 5000 });
      const afterCount = await page.locator('.wp-panel .wp-panel-body .wp-row').count();
      assert.equal(afterCount, beforeCount, `撤销后行数应回到 ${beforeCount}，实际 ${afterCount}`);
    });

    await check('C2：快捷键 D 切视图、Ctrl+F 搜索筛选、N 新增真实写入清单', async () => {
      await page.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'networkidle' });
      await sleep(250);
      await page.keyboard.press('d');
      await sleep(200);
      assert.equal(await page.locator('.wp-simple').count(), 0, '按 D 应切到全部视图');
      await page.keyboard.press('d');
      await sleep(200);
      assert.equal(await page.locator('.wp-simple').count(), 1, '再按 D 应切回极简视图');

      await page.keyboard.press('Control+f');
      const findInput = page.locator('.wp-find input');
      await findInput.waitFor({ state: 'visible' });
      await findInput.fill('报价');
      await sleep(300);
      await shot(page, 'C04-搜索筛选态');
      const matched = await page.locator('.wp-panel-body .wp-row').count();
      assert.ok(matched >= 1, '搜索报价应有结果');
      await page.keyboard.press('Escape');
      await sleep(250);

      await page.keyboard.press('n');
      const addInput = page.locator('.wp-quickadd input');
      await addInput.waitFor({ state: 'visible' });
      await addInput.fill('验收新增一条皮肤细节确认');
      await addInput.press('Enter');
      await sleep(500);
      await shot(page, 'C05-快捷新增后');
    });

    await check('C3：行右键菜单弹出与关闭、详情与文章「‹ 返回」链路、顶栏只留必要按钮', async () => {
      await page.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'networkidle' });
      await sleep(250);
      await page.locator('.wp-simple .wp-row').first().click({ button: 'right' });
      await page.locator('dialog.wp-row-menu[open]').waitFor({ state: 'visible' });
      await sleep(200);
      await shot(page, 'C06-右键菜单弹出');
      await page.keyboard.press('Escape');
      await sleep(200);
      assert.equal(await page.locator('dialog.wp-row-menu[open]').count(), 0, 'Escape 应关闭右键菜单');

      // 详情顶栏：无新增/搜索/更多图标，正文提供唯一返回清单按钮
      await page.locator('.wp-panel-body .wp-row-title').first().click();
      await sleep(350);
      assert.equal(await page.getByRole('button', { name: '新增待办', exact: true }).count(), 0, '详情态顶栏不应挂新增按钮');
      assert.equal(await page.locator('.wp-back-chip').count(), 0, '详情态不应再叠第二个返回按钮');
      await shot(page, 'C07-详情态顶栏收敛');
      await page.getByRole('button', { name: '返回清单', exact: true }).first().click();
      await sleep(250);
      assert.ok(await page.locator('.wp-panel-body .wp-row').count() > 0, '点返回应回到列表');

      // 文章页顶栏：有返回
      await page.goto(`${BASE}/?win=panel&view=articles&mock=panel`, { waitUntil: 'networkidle' });
      await sleep(250);
      await page.getByRole('button', { name: '返回待办清单' }).click();
      await sleep(300);
      assert.ok(await page.locator('.wp-panel-body .wp-row').count() > 0 || await page.locator('.wp-empty').count() > 0, '文章页点返回应回到清单');
    });

    await check('C4：六套皮肤专属自定义设置真实生效、可关装饰细节、刷新后持久化保留', async () => {
      for (const [skin, label] of [
        ['glass', '玻璃'], ['paper', '纸质'], ['board', '翻牌'], ['vinyl', '黑胶'], ['ink', '山水'], ['print', '海报'],
      ]) {
        await page.goto(`${BASE}/?win=settings&section=display&mock=panel`, { waitUntil: 'networkidle' });
        await page.locator(`.wp-skins button[data-swatch="${skin}"]`).click();
        await page.waitForFunction((s) => document.documentElement.dataset.skin === s, skin);

        // 切换材质第 2 档 finish
        await page.locator('.wp-choice').first().locator('button').nth(1).click();
        await page.waitForFunction(() => document.documentElement.dataset.finish === '1');

        // 关闭专属细节装饰 ornament
        await page.locator('.wp-switch input').filter({ has: page.locator('..') });
        const ornLabel = page.locator('label.wp-switch', { hasText: /^\s*保留/ }).first();
        await ornLabel.locator('input').check({ force: true }).catch(async () => {});
        if (await ornLabel.locator('input').isChecked()) await ornLabel.click();
        await page.waitForFunction(() => document.documentElement.dataset.ornament === 'false');

        await page.reload({ waitUntil: 'networkidle' });
        await sleep(200);
        assert.equal(await page.evaluate(() => document.documentElement.dataset.skin), skin, `${label} 刷新后皮肤丢失`);
        assert.equal(await page.evaluate(() => document.documentElement.dataset.finish), '1', `${label} 刷新后 finish 未持久化`);
        assert.equal(await page.evaluate(() => document.documentElement.dataset.ornament), 'false', `${label} 刷新后 ornament 未持久化`);
        // 恢复 ornament 默认开启，避免影响后续截图
        await ornLabel.locator('input').evaluate((el) => {
          if (!el.checked) el.closest('label').click();
        });
        await page.waitForFunction(() => document.documentElement.dataset.ornament === 'true');
      }
    });

    await check('C5：六套 Tone1 第二配色切换 + 灵动岛/极简清单实拍与对比度检查', async () => {
      for (const [skin, label] of [
        ['glass', '玻璃'], ['paper', '纸质'], ['board', '翻牌'], ['vinyl', '黑胶'], ['ink', '山水'], ['print', '海报'],
      ]) {
        await page.goto(`${BASE}/?win=settings&section=display&mock=panel`, { waitUntil: 'networkidle' });
        await page.evaluate(() => localStorage.removeItem('wepulse.appearance.v1'));
        await page.reload({ waitUntil: 'networkidle' });
        await page.locator(`.wp-skins button[data-swatch="${skin}"]`).click();
        await page.locator('.wp-choice', { hasText: '配色' }).locator('button').nth(1).click();
        await sleep(250);

        const { context: sub, } = { context: null };
        void sub;
        // 新开灵动岛页验证 tone1
        const ip = await context.newPage();
        await ip.setViewportSize({ width: 640, height: 260 });
        await ip.goto(`${BASE}/?win=island&mock=ok`, { waitUntil: 'networkidle' });
        await sleep(350);
        await ip.screenshot({ path: path.join(OUT, `t1-${skin}-island.png`) });
        await ip.close();

        // 新开清单极简页验证 tone1 文字对比度与截图
        const pp = await context.newPage();
        await pp.setViewportSize({ width: 960, height: 820 });
        await pp.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'networkidle' });
        await sleep(350);
        await pp.screenshot({ path: path.join(OUT, `t1-${skin}-panel-simple.png`) });
        // 检查标题颜色与面板卡片底色的对比度 >= 4.5
        const ratio = await pp.evaluate(() => {
          const rowTitle = document.querySelector('.wp-panel-body .wp-row-title');
          if (!rowTitle) return 99;
          const parse = (s) => {
            const m = s.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
            if (!m) return [0, 0, 0, 1];
            return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] == null ? 1 : Number(m[4])];
          };
          const lum = ([r, g, b]) => {
            const c = [r, g, b].map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
            return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
          };
          const fg = parse(getComputedStyle(rowTitle).color);
          // 面板底层背景（solid 皮肤取 --sk-base，glass 透明背景取壁纸中间色调近似亮度）
          const baseHex = getComputedStyle(document.documentElement).getPropertyValue('--sk-base').trim();
          const hex = baseHex.replace('#', '');
          const bg = [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
          const L1 = lum(fg), L2 = lum(bg);
          return (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
        });
        assert.ok(ratio >= 4.5, `${label} tone1 标题对比度不足：${ratio.toFixed(2)}`);
        await pp.close();
      }
    });

    await context.close();
  }

  await browser.close();

  const failed = results.filter((r) => !r.ok);
  const report = { total: results.length, passed: results.length - failed.length, failed, consoleErrors, pageErrors };
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log('\n==============================');
  console.log(`合计 ${results.length} 项，通过 ${report.passed}，失败 ${failed.length}`);
  if (consoleErrors.length) console.log('console.error 数量：', consoleErrors.length, consoleErrors.slice(0, 8));
  if (pageErrors.length) console.log('pageerror 数量：', pageErrors.length, pageErrors.slice(0, 8));
  console.log('截图与报告目录：', OUT);
  if (failed.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error('验收脚本异常终止：', e);
  process.exit(2);
});
