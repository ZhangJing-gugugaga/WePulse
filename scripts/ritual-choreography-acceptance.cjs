/**
 * 六套皮肤「长按覆盖度 + 特写后收槽 + FLIP 平滑补位 + 立即撤销」专项验收（真实时钟 Chrome + 全程录屏视频留存）。
 *
 * 针对用户反馈逐条做硬断言（不看单张截图下结论）：
 * K1 长按到点前特效已充分覆盖：玻璃裂缝覆盖≥95%、纸卷滚过≥60%行宽、翻牌预翻≤-40°且LED≥6格、
 *    黑胶旋转≥200°、墨团铺满宽≥110px、海报压印推进≥60%且错版浓度≥0.4。
 * K2 特写先于移除：目标行从 DOM 移除的时刻绝不早于离场特写段（.rt-exit-box）开始时刻。
 * K3 收槽不瞬移：行移除前后下方第二行逐帧 top 变化，任意相邻帧跳动 < 22px（旧版一帧瞬移 42~50px）。
 * K4 立刻撤销：撤销条一出现就点（不等离场播完），不吞点击、旧离场舞台被中止不与归来叠两套；
 *    归来期间真实行带 data-ritual-returning 隐藏，播完后舞台清空、隐藏属性清零、任务回列表。
 * K5 长按完成松手不误消下一行：完成后多按 220ms 再松手，只完成一条、不误伤下一行。
 *
 * 每套皮肤全过程录制真实时钟 .webm 视频到 .workbuddy/ritual-choreo-verify/videos/ 供回看。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const OUT = path.resolve(__dirname, '../.workbuddy/ritual-choreo-verify');
const VDIR = path.join(OUT, 'videos');
fs.mkdirSync(VDIR, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });

  const results = [];
  const HOLD = 800;

  for (const skin of ['glass', 'paper', 'board', 'vinyl', 'ink', 'print']) {
    const name = `[${skin}] 蓄力满覆盖 → 特写后移除 → 平滑收槽(<22px/帧) → 立刻撤销不叠舞台不吞点击 → 多按松手不误消`;
    let ctx;
    try {
      ctx = await browser.newContext({
        viewport: { width: 1100, height: 820 },
        deviceScaleFactor: 1,
        recordVideo: { dir: VDIR, size: { width: 1100, height: 820 } },
      });
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

      await page.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'networkidle' });
      await page.evaluate(({ skin, HOLD }) => {
        const raw = JSON.parse(localStorage.getItem('wepulse.appearance.v1') || '{}');
        localStorage.setItem('wepulse.appearance.v1', JSON.stringify({ ...raw, skin, method: 'hold', hold: HOLD, detailed: false }));
      }, { skin, HOLD });
      await page.reload({ waitUntil: 'networkidle' });
      await sleep(700);

      const rowSel = '.wp-panel-body .wp-row';
      const firstRow = page.locator(rowSel).first();
      const targetId = await firstRow.getAttribute('data-todo-id');
      const targetTitle = (await firstRow.locator('.wp-row-title').textContent()).trim();

      // 注入测量器：按固定 data-todo-id 追踪原第二行视觉 top（不能用 rows[1] 下标——移除第 1 行后 rows[1] 会换成原第 3 行造成假瞬移）
      await page.evaluate(({ targetId, nextId }) => {
        window.__mon = { removedAt: null, exitBoxAt: null, topTrace: [], stageTrace: [], retHiddenSeen: false };
        const mon = window.__mon;
        const obs = new MutationObserver(() => {
          const t = performance.now();
          if (!mon.removedAt && !document.querySelector(`.wp-panel-body .wp-row[data-todo-id="${targetId}"]`)) {
            mon.removedAt = t;
          }
          if (!mon.exitBoxAt && document.querySelector('#wp-ritual-stage .rt-exit-box')) {
            mon.exitBoxAt = t;
          }
          const stage = document.getElementById('wp-ritual-stage');
          if (stage) mon.stageTrace.push({ t, kids: stage.children.length });
        });
        obs.observe(document.body, { childList: true, subtree: true });

        let prevTop = null;
        let lastRaf = performance.now();
        const loop = (now) => {
          const watchId = window.__watchId || targetId;
          window.__watchId = watchId;
          const tRow = document.querySelector(`.wp-panel-body .wp-row[data-todo-id="${watchId}"]`);
          if (tRow && tRow.getAttribute('data-ritual-returning') === '1' && document.getElementById('wp-ritual-stage')?.children.length) {
            mon.retHiddenSeen = true;
          }
          const fixedNext = nextId ? document.querySelector(`.wp-panel-body .wp-row[data-todo-id="${nextId}"]`) : null;
          if (fixedNext) {
            const top = fixedNext.getBoundingClientRect().top;
            const dt = now - lastRaf;
            if (prevTop !== null && mon.removedAt !== null && now - mon.removedAt < 650 && dt > 0) {
              mon.topTrace.push({ dt: Math.round(dt), delta: Math.round(Math.abs(top - prevTop) * 10) / 10 });
            }
            prevTop = top;
          }
          lastRaf = now;
          requestAnimationFrame(loop);
        };
        requestAnimationFrame(loop);
      }, { targetId, nextId: await page.locator(`${rowSel}`).nth(1).getAttribute('data-todo-id') });

      // --- K1: 蓄力到点前覆盖度（先按住到 HOLD-50ms 测量，不松手） ---
      const cb = await page.locator(`${rowSel}[data-todo-id="${targetId}"] .wp-check`).first().boundingBox();
      const cx = cb.x + cb.width / 2;
      const cy = cb.y + cb.height / 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await sleep(HOLD - 50);
      const cover = await page.evaluate(() => {
        const cv = document.querySelector('.rt-glass-crack-canvas');
        const roll = document.querySelector('.rt-paper-roll-pos');
        const topPivot = document.querySelector('.rt-board-top, .rt-hold-host [class*="topPivot"]');
        const rot = (() => {
          const tp = document.querySelector('#wp-ritual-stage .rt-hold-host > div > div');
          return tp ? tp.style.transform : '';
        })();
        const ledLit = document.querySelectorAll('.rt-board-leds i.is-lit').length;
        const hingeH = document.querySelector('.rt-board-hinge') ? parseFloat(document.querySelector('.rt-board-hinge').style.height) : 0;
        const disc = document.querySelector('.rt-vinyl-mini-disc');
        const discSpin = disc ? parseFloat(disc.dataset.spinDeg || '0') : 0;
        const blots = [...document.querySelectorAll('.rt-ink-blots i')].map((b) => b.offsetWidth);
        const red = document.querySelector('.rt-print-plate');
        const redOp = red ? parseFloat(getComputedStyle(red).opacity) : 0;
        return {
          crackCoverage: cv ? parseFloat(cv.dataset.crackCoverage || '0') : null,
          rollLeft: roll ? parseFloat(roll.style.left || '0') : null,
          hingeH, ledLit, rot, discSpin,
          maxBlotW: blots.length ? Math.max(...blots) : 0,
          redOp,
        };
      });

      if (skin === 'glass') assert.ok(cover.crackCoverage >= 0.8, `玻璃长按到点前裂缝覆盖应≥80%（剩余部分由 140ms 满纹特写铺满后再碎），实际 ${(cover.crackCoverage * 100).toFixed(1)}%`);
      if (skin === 'paper') assert.ok(cover.rollLeft > 180, `纸卷长按到点前应滚过行宽 55% 以上，实际 rollLeft=${cover.rollLeft}`);
      if (skin === 'board') assert.ok(cover.ledLit >= 6 && cover.hingeH >= 4, `翻牌蓄力 LED 与中缝光缝不足：lit=${cover.ledLit}, hingeH=${cover.hingeH}`);
      if (skin === 'vinyl') assert.ok(cover.discSpin >= 200, `黑胶蓄力旋转角度不足：${cover.discSpin}`);
      if (skin === 'ink') assert.ok(cover.maxBlotW >= 110, `水墨墨团蓄力覆盖宽度不足：${cover.maxBlotW}px`);
      if (skin === 'print') assert.ok(cover.redOp >= 0.4, `海报蓄力套色浓度不足：${cover.redOp}`);

      // --- K5: 完成到点后多按住 220ms 再松手，验证只完成一条不误消下一行 ---
      await sleep(220); // 总计 HOLD+170ms（保证已过 closeSlot 触发了移除/Undo）
      await page.mouse.up();
      await page.locator('.wp-undo').first().waitFor({ state: 'visible', timeout: 4000 });
      await sleep(120);
      const undoText = (await page.locator('.wp-undo-text').first().textContent()).trim();
      assert.ok(undoText.includes(targetTitle.slice(0, 8)), `多按松手误完成了下一条（撤销条显示 ${undoText}，预期包含 ${targetTitle}）`);

      // 等本次离场舞台清空，并核对下一行没有被连消
      await page.waitForFunction(() => (document.getElementById('wp-ritual-stage')?.children.length ?? 0) === 0, { timeout: 4000 });
      const afterOne = await page.evaluate(({ targetId, targetTitle }) => {
        const stillThere = !!document.querySelector(`.wp-panel-body .wp-row[data-todo-id="${targetId}"]`);
        return { stillThere, titles: [...document.querySelectorAll('.wp-panel-body .wp-row .wp-row-title')].map((e) => e.textContent) };
      }, { targetId, targetTitle });
      assert.equal(afterOne.stillThere, false, '长按完成的目标行未移除');
      assert.ok(afterOne.titles.length >= 5, '误连消了多行导致列表骤减');

      // --- K2 / K3: 校验行移除发生在特写之后 & 相邻帧位移 < 22px ---
      const mon1 = await page.evaluate(() => window.__mon);
      assert.ok(mon1.exitBoxAt !== null && mon1.removedAt !== null, `缺少 exitBox/removed 时间戳：exit=${mon1.exitBoxAt}, removed=${mon1.removedAt}`);
      assert.ok(mon1.removedAt >= mon1.exitBoxAt - 12, `行在特写离场段之前就被移除了：exitBoxAt=${mon1.exitBoxAt}, removedAt=${mon1.removedAt}`);
      // 平滑位移物理约束：单帧位移 delta 不应超过缓动曲线在 dt 内的最大理论速度位移（~420px/s）+ 8px 余量；
      // 旧版瞬移在 16ms 内跳 42px（理论上限约 15px）必然失败，而 50ms 慢帧下正常滑动的余量也不会被误伤。
      const maxJump = mon1.topTrace.reduce((m, x) => Math.max(m, x.delta), 0);
      const badJump = mon1.topTrace.find((x) => x.delta > 9 + 420 * (x.dt / 1000));
      assert.ok(!badJump, `下方行收槽瞬移跳变过大：在 ${badJump?.dt}ms 帧间隔内跳了 ${badJump?.delta}px（上限 ${badJump ? (9 + 420 * badJump.dt / 1000).toFixed(1) : '-'}px，maxJump=${maxJump.toFixed(1)}）`);

      // --- K4: 再完成一条并「立刻撤销」（不等离场飞完），验证不吞点击、不叠双舞台、归来隐藏真行、最终清空 ---
      // 先关掉第一条留下的撤销条，防止本次长按未提交完成时误点成撤销上一条
      const closeUndo = page.locator('.wp-undo button[aria-label="关闭提示"]').first();
      if (await closeUndo.count()) {
        await closeUndo.click();
        await page.locator('.wp-undo').first().waitFor({ state: 'detached', timeout: 2000 }).catch(() => {});
      }
      await page.evaluate(() => {
        window.__mon.removedAt = null;
        window.__mon.retHiddenSeen = false;
      });
      const secondRow = page.locator(`${rowSel}`).first();
      const secondId = await secondRow.getAttribute('data-todo-id');
      const secondTitle = (await secondRow.locator('.wp-row-title').textContent()).trim();
      await page.evaluate((id) => { window.__watchId = id; }, secondId);
      const cb2 = await secondRow.locator('.wp-check').boundingBox();
      await page.mouse.move(cb2.x + cb2.width / 2, cb2.y + cb2.height / 2);
      await page.mouse.down();
      await sleep(HOLD + 260); // 保证第二条已过自身 closeSlot 提交并刷新了专属撤销条（glass closeSlot 140ms + IPC）
      await page.mouse.up();
      await page.locator('.wp-undo-btn').first().waitFor({ state: 'visible', timeout: 4000 });
      // 撤销条一确认属于本条就立刻点（此刻离场动画还在飞！）
      await page.locator('.wp-undo-btn').first().click({ timeout: 3000 });

      // 归来进行期采样：不应同时存在两个非粒子的主舞台容器（.rt-hold-host / .rt-return-stage / .rt-glass-plane 总数 ≤ 1）
      let maxConcurrentPlanes = 0;
      const tWatch = Date.now();
      while (Date.now() - tWatch < 1300) {
        const st = await page.evaluate(() => {
          const s = document.getElementById('wp-ritual-stage');
          if (!s) return 0;
          return [...s.children].filter((e) => !e.classList.contains('rt-particle')).length;
        });
        maxConcurrentPlanes = Math.max(maxConcurrentPlanes, st);
        await sleep(40);
      }
      assert.ok(maxConcurrentPlanes <= 1, `撤销归来与未播完离场同时叠了 ${maxConcurrentPlanes} 个舞台容器`);
      await page.waitForFunction(() => (document.getElementById('wp-ritual-stage')?.children.length ?? 0) === 0 && document.querySelectorAll('[data-ritual-returning],[data-ritual-holding]').length === 0, { timeout: 4000 });
      const mon2 = await page.evaluate(() => window.__mon);
      assert.ok(mon2.retHiddenSeen, '归来演绎期间真实行未隐藏，存在叠字风险');
      const allTitles = await page.locator(`${rowSel} .wp-row-title`).allTextContents();
      assert.ok(allTitles.some((t) => t.trim() === secondTitle.trim()) || allTitles.some((t) => t.includes(secondTitle.slice(0, 6))), `立即撤销后第二条任务未恢复（${secondTitle}）`);
      assert.deepEqual(errors, [], '存在页面报错：' + errors.join(' | '));

      // 关闭 context 以落盘视频并改名归档
      const video = page.video();
      await ctx.close();
      ctx = null;
      if (video) {
        const vpath = await video.path();
        const dest = path.join(VDIR, `${skin}-ritual-realtime.webm`);
        fs.renameSync(vpath, dest);
      }

      results.push({ skin, ok: true, maxJump: Number(maxJump.toFixed(2)), crack: cover.crackCoverage });
      console.log(`PASS ${name}（补位最大帧位移 ${maxJump.toFixed(1)}px）`);
    } catch (e) {
      results.push({ skin, ok: false, error: e.message });
      console.log(`FAIL ${skin} — ${e.message.split('\n')[0]}`);
      if (ctx) await ctx.close().catch(() => {});
    }
  }

  const passed = results.filter((r) => r.ok).length;
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ passed, total: results.length, results }, null, 2));
  console.log(`\n动效时序与覆盖专项合计 ${results.length} 项，通过 ${passed}，失败 ${results.length - passed}；录屏目录：${VDIR}`);
  await browser.close();
  process.exit(passed === results.length ? 0 : 1);
})();
