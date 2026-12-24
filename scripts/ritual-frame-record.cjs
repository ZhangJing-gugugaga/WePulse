/**
 * 六套皮肤完成动效「30fps 精确逐帧录制 + 帧级硬断言」工具。
 *
 * 为什么不用普通 CDP screencast 或几张截图：
 * - CDP screencast 的 metadata.timestamp 是纪元秒、与 Performance.Timestamp（系统启动秒）不同源，混算会把所有格画成第 0 帧；
 * - 无 GPU headless 下 Chrome 只在想提交时才吐 screencast 帧（玻璃 5 秒只吐 30 帧），会漏掉关键中间帧；
 * - 静态截图看不到「蓄力还没铺满就结束」「收槽瞬移撞穿」「离场未清完归来又叠上」这类时序问题。
 *
 * 本工具在页面注入受控虚拟时钟（接管 performance.now / setTimeout / setInterval / rAF / WAAPI），
 * 每次精确推进 1/30 秒（33.33ms），微任务与 MessageChannel 宏任务冲刷完毕后截取真实合成画面并读取同行 DOM 状态，
 * 一帧不丢、每帧时间与 DOM 严格对齐，再用 ffmpeg（image2pipe -> libvpx-vp9）合成可直接播放的 30fps .webm。
 *
 * 用法（需 dev server 在 BASE_URL 运行，默认 http://127.0.0.1:5173）：
 *   node scripts/ritual-frame-record.cjs [输出目录=.workbuddy/ritual-frame-verify] [holdMs=700] [skins=glass,paper,board,vinyl,ink,print]
 *
 * 环境变量：
 *   BASE_URL     预览地址（默认 http://127.0.0.1:5173）
 *   CHROME_PATH  Chrome 可执行文件路径
 *   FFMPEG_PATH  ffmpeg 路径（默认自动搜索 ~/AppData/Local/ms-playwright/ffmpeg-*）
 *
 * 注意：请通过 `node ...` 运行时带上能解析 `playwright` 的 NODE_PATH（与 scripts/ui-acceptance.cjs 一致）。
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { chromium } = require('playwright');

const OUT = path.resolve(process.argv[2] || '.workbuddy/ritual-frame-verify');
const HOLD = Number(process.argv[3] || 700);
const SKINS = (process.argv[4] || 'glass,paper,board,vinyl,ink,print').split(',');
const DT = 1000 / 30;
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';

function findFfmpeg() {
  if (process.env.FFMPEG_PATH && fs.existsSync(process.env.FFMPEG_PATH)) return process.env.FFMPEG_PATH;
  const dir = path.join(os.homedir(), 'AppData/Local/ms-playwright');
  if (!fs.existsSync(dir)) return null;
  const subs = fs.readdirSync(dir).filter((d) => d.startsWith('ffmpeg-')).sort().reverse();
  for (const sub of subs) {
    const exe = path.join(dir, sub, process.platform === 'win32' ? 'ffmpeg-win64.exe' : 'ffmpeg');
    if (fs.existsSync(exe)) return exe;
  }
  return null;
}

const INIT_SCRIPT = `
(() => {
  let vt = 10000;
  performance.now = () => vt;
  let timerSeq = 1;
  const timers = new Map();
  const intervals = new Map();
  window.setTimeout = (fn, delay = 0, ...args) => {
    const id = timerSeq++;
    timers.set(id, { due: vt + Math.max(0, Number(delay) || 0), fn, args });
    return id;
  };
  window.clearTimeout = (id) => { timers.delete(id); };
  window.setInterval = (fn, delay = 0, ...args) => {
    const id = timerSeq++;
    const period = Math.max(4, Number(delay) || 0);
    intervals.set(id, { period, next: vt + period, fn, args });
    return id;
  };
  window.clearInterval = (id) => { intervals.delete(id); };

  let rafSeq = 1;
  let rafQueue = new Map();
  window.requestAnimationFrame = (cb) => { const id = rafSeq++; rafQueue.set(id, cb); return id; };
  window.cancelAnimationFrame = (id) => { rafQueue.delete(id); };

  const mc = new MessageChannel();
  let flushResolve = null;
  mc.port1.onmessage = () => { const r = flushResolve; flushResolve = null; if (r) r(); };
  const nativeYield = () => new Promise((r) => { flushResolve = r; mc.port2.postMessage(1); });
  const origAnimate = Element.prototype.animate;
  Element.prototype.animate = function (kf, opts) {
    const a = origAnimate.call(this, kf, opts);
    a.pause();
    a.__startVt = vt;
    return a;
  };
  const tracked = new Set();
  async function flushAll() {
    await Promise.resolve();
    await nativeYield();
    await Promise.resolve();
  }

  window.__stepVt = async (dtMs) => {
    const target = vt + dtMs;
    while (vt < target - 1e-6) {
      vt = Math.min(target, vt + 5);
      const due = [];
      for (const [id, t] of timers) if (t.due <= vt) { timers.delete(id); due.push(t); }
      for (const [id, iv] of intervals) if (iv.next <= vt) { iv.next += iv.period; due.push({ fn: iv.fn, args: iv.args }); }
      for (const t of due) { try { t.fn(...t.args); } catch (e) { console.error(e); } }

      const cbs = [...rafQueue.values()]; rafQueue.clear();
      for (const cb of cbs) { try { cb(vt); } catch (e) { console.error(e); } }
      await flushAll();

      for (const a of document.getAnimations({ subtree: true })) {
        if (a.__startVt === undefined) { a.__startVt = vt - (Number(a.currentTime) || 0); a.pause(); tracked.add(a); }
      }
      for (const a of tracked) {
        if (!a.effect || a.playState === 'finished') { tracked.delete(a); continue; }
        const elapsed = vt - a.__startVt;
        try {
          a.currentTime = elapsed;
          const end = a.effect.getComputedTiming().endTime;
          if (Number.isFinite(end) && elapsed >= end) a.finish();
        } catch {}
      }
      await flushAll();
    }
  };
  window.__flushVt = flushAll;
})();
`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const ffmpeg = findFfmpeg();
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--disable-background-timer-throttling'],
  });

  let failed = 0;
  let total = 0;
  const summary = [];

  for (const skin of SKINS) {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 840 }, deviceScaleFactor: 1 });
    await ctx.addInitScript(INIT_SCRIPT);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

    await page.goto(`${BASE}/?win=panel&mock=panel`, { waitUntil: 'domcontentloaded' });
    await page.evaluate(({ skin, HOLD }) => {
      const raw = JSON.parse(localStorage.getItem('wepulse.appearance.v1') || '{}');
      localStorage.setItem('wepulse.appearance.v1', JSON.stringify({ ...raw, skin, method: 'hold', hold: HOLD }));
    }, { skin, HOLD });
    await page.reload({ waitUntil: 'domcontentloaded' });
    for (let i = 0; i < 40; i++) await page.evaluate(() => window.__stepVt(33.333));

    const cdp = await ctx.newCDPSession(page);
    const panelBox = await page.locator('.wp-panel').first().boundingBox();
    const clip = {
      x: Math.max(0, Math.floor(panelBox.x - 60)),
      y: Math.max(0, Math.floor(panelBox.y - 40)),
      width: Math.ceil(Math.min(1100 - Math.max(0, panelBox.x - 60), panelBox.width + 420)),
      height: Math.ceil(Math.min(840 - Math.max(0, panelBox.y - 40), panelBox.height + 170)),
    };

    const initialIds = await page.locator('.wp-panel-body .wp-row').evaluateAll((els) => els.map((e) => e.dataset.todoId));
    const targetId = initialIds[0];
    const nextId = initialIds[1];
    const cb = await page.locator(`.wp-panel-body .wp-row[data-todo-id="${targetId}"] .wp-check`).boundingBox();
    const cx = cb.x + cb.width / 2;
    const cy = cb.y + cb.height / 2;
    const nextBaseTop = await page.locator(`.wp-panel-body .wp-row[data-todo-id="${nextId}"]`).evaluate((e) => e.getBoundingClientRect().top);

    async function runTimeline(name, durationMs, actions) {
      const fdir = path.join(OUT, `${skin}-${name}-frames`);
      fs.rmSync(fdir, { recursive: true, force: true });
      fs.mkdirSync(fdir, { recursive: true });
      const steps = Math.round(durationMs / DT);
      const meta = [];
      let actionIdx = 0;

      for (let i = 0; i <= steps; i++) {
        const tRel = i * DT;
        while (actionIdx < actions.length && actions[actionIdx].at <= tRel + 0.5) {
          await actions[actionIdx++].run();
        }
        if (i > 0) await page.evaluate((dt) => window.__stepVt(dt), DT);
        await page.evaluate(() => window.__flushVt());

        const shot = await cdp.send('Page.captureScreenshot', {
          format: 'jpeg', quality: 88,
          clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1 },
          fromSurface: true,
        });
        fs.writeFileSync(path.join(fdir, `f_${String(i).padStart(5, '0')}.jpg`), Buffer.from(shot.data, 'base64'));

        const st = await page.evaluate(({ targetId, nextId, nextBaseTop }) => {
          const row = document.querySelector(`.wp-panel-body .wp-row[data-todo-id="${targetId}"]`);
          const next = nextId ? document.querySelector(`.wp-panel-body .wp-row[data-todo-id="${nextId}"]`) : null;
          const stage = document.getElementById('wp-ritual-stage');
          let crackReachPct = null;
          const cv = document.querySelector('.rt-glass-crack-canvas');
          if (cv) {
            const ctx2 = cv.getContext('2d');
            const dpr = cv.width / (row ? row.getBoundingClientRect().width : 360);
            const w = cv.width;
            const midY = Math.floor(cv.height * 0.5);
            const data = ctx2.getImageData(0, midY, w, 1).data;
            let maxX = -1;
            for (let x = 0; x < w; x++) if (data[x * 4 + 3] > 25) maxX = x;
            const rowW = row ? row.getBoundingClientRect().width : 360;
            crackReachPct = maxX < 0 ? 0 : Math.round((maxX / dpr / rowW) * 100);
          }
          return {
            rowInDom: !!row,
            rowHidden: row ? (row.getAttribute('data-ritual-holding') === '1' || row.getAttribute('data-ritual-returning') === '1') : null,
            nextShift: next ? Math.round((nextBaseTop - next.getBoundingClientRect().top) * 10) / 10 : null,
            stageCount: stage ? stage.children.length : 0,
            stageHasExitBox: stage ? [...stage.children].some((el) => el.classList.contains('rt-exit-box') || el.classList.contains('rt-exit')) : false,
            undo: !!document.querySelector('.wp-undo'),
            crackReachPct,
            crackCoverage: cv && cv.dataset.crackCoverage !== undefined ? parseFloat(cv.dataset.crackCoverage) : null,
          };
        }, { targetId, nextId, nextBaseTop });
        meta.push({ frame: i, t: Math.round(tRel), ...st });
      }

      fs.writeFileSync(path.join(fdir, 'frames.json'), JSON.stringify({ clip, holdMs: HOLD, meta }, null, 2));
      if (ffmpeg) {
        const bufs = meta.map((m) => fs.readFileSync(path.join(fdir, `f_${String(m.frame).padStart(5, '0')}.jpg`)));
        const r = spawnSync(ffmpeg, [
          '-y', '-hide_banner', '-loglevel', 'error',
          '-f', 'image2pipe', '-framerate', '30', '-c:v', 'mjpeg', '-i', 'pipe:0',
          '-c:v', 'libvpx-vp9', '-b:v', '2.5M', '-pix_fmt', 'yuv420p',
          path.join(OUT, `${skin}-${name}-30fps.webm`),
        ], { input: Buffer.concat(bufs), maxBuffer: 128 * 1024 * 1024 });
        if (r.status !== 0) console.log(`  [ffmpeg warn ${skin}/${name}]`, String(r.stderr).slice(0, 160));
      }
      return meta;
    }

    const record = (name, ok, detail) => {
      total++;
      if (!ok) failed++;
      summary.push({ skin, scenario: name, ok, detail });
      console.log(`${ok ? 'PASS' : 'FAIL'} [${skin}/${name}] ${detail}`);
    };

    // A) 长按中途松手取消
    const cancelHold = Math.round(HOLD * 0.55);
    const cancelMeta = await runTimeline('A-cancel', cancelHold + 650, [
      { at: 0, run: async () => { await page.mouse.move(cx, cy); await page.mouse.down(); } },
      { at: cancelHold, run: async () => { await page.mouse.up(); } },
    ]);
    const cTail = cancelMeta.slice(-5);
    const cOk = cancelMeta.every((m) => m.rowInDom) && cTail.every((m) => m.stageCount === 0 && !m.rowHidden && !m.undo);
    record('A-cancel', cOk, `提前松手后任务保留、舞台清空且无隐藏残留（尾部 stage=${cTail[0].stageCount}）`);

    // B) 长按完成：特写后移除 + 平滑收槽
    const exitMeta = await runTimeline('B-exit', HOLD + 1050, [
      { at: 0, run: async () => { await page.mouse.move(cx, cy); await page.mouse.down(); } },
      { at: HOLD + 240, run: async () => { await page.mouse.up(); } },
    ]);
    const firstRemovedIdx = exitMeta.findIndex((m) => !m.rowInDom);
    const removedFrame = firstRemovedIdx >= 0 ? exitMeta[firstRemovedIdx] : null;
    const afterRemoval = firstRemovedIdx >= 0 ? exitMeta.slice(firstRemovedIdx, firstRemovedIdx + 9) : [];
    const shifts = afterRemoval.map((m) => m.nextShift).filter((v) => v !== null);
    const monotonic = shifts.every((v, i) => i === 0 || v >= shifts[i - 1] - 1.2);
    const maxSingleStep = shifts.slice(1).reduce((mx, v, i) => Math.max(mx, Math.abs(v - shifts[i])), 0);
    const eTail = exitMeta.slice(-5);
    const maxCrackHold = Math.max(...exitMeta.filter((m) => m.t <= HOLD + 100).map((m) => m.crackReachPct ?? 0));
    const bOk =
      firstRemovedIdx >= 0 &&
      removedFrame.stageHasExitBox &&
      monotonic &&
      maxSingleStep < 22 &&
      eTail.every((m) => m.stageCount === 0 && m.undo) &&
      (skin !== 'glass' || maxCrackHold >= 70);
    record('B-exit', bOk,
      `移除帧已有离场特写=${removedFrame ? removedFrame.stageHasExitBox : '未移除'}；补位单调=${monotonic} 最大单帧位移=${maxSingleStep.toFixed(1)}px；舞台清空=${eTail[0].stageCount === 0}${skin === 'glass' ? `；裂纹横向覆盖峰值=${maxCrackHold}%` : ''}`);

    // C) 撤销时光倒流
    const undoBox = await page.locator('.wp-undo-btn').first().boundingBox().catch(() => null);
    if (undoBox) {
      const ux = undoBox.x + undoBox.width / 2;
      const uy = undoBox.y + undoBox.height / 2;
      const undoMeta = await runTimeline('C-undo', 1200, [
        { at: 20, run: async () => { await page.mouse.move(ux, uy); await page.mouse.down(); await page.mouse.up(); } },
      ]);
      const hiddenDuringReturn = undoMeta.some((m) => m.rowInDom && m.rowHidden);
      const uTail = undoMeta.slice(-5);
      const uOk = hiddenDuringReturn && uTail.every((m) => m.stageCount === 0 && m.rowInDom && !m.rowHidden);
      record('C-undo', uOk, `归来期真实行隐藏=${hiddenDuringReturn}（无叠字）；尾部任务在列表=${uTail[0].rowInDom} 舞台=${uTail[0].stageCount}`);
    } else {
      record('C-undo', false, '未找到撤销按钮');
    }

    assert.deepEqual(errors, [], `[${skin}] 页面报错: ${errors.join(' | ')}`);
    await ctx.close();
  }

  fs.writeFileSync(path.join(OUT, 'frame-report.json'), JSON.stringify({ passed: total - failed, total, summary }, null, 2));
  console.log(`\n30fps 逐帧硬断言合计 ${total} 项，通过 ${total - failed}，失败 ${failed}；视频与逐帧序列目录：${OUT}`);
  await browser.close();
  process.exit(failed === 0 ? 0 : 1);
})();
