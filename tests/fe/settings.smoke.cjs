// 手动运行的 Edge 组件验证。仅打开本机 Vite mock，不请求 Tauri 或真实微信。
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const click = (page, name) => page.getByRole('button', { name, exact: true }).first().click();
const cfg = page => page.evaluate(() => window.__wepulseMock.invoke('cfg_get', {}));

async function onboarding(page) {
  const actionsVisible = async () => {
    const fits = await page.locator('.wp-step-actions').evaluate(el => {
      const box = el.getBoundingClientRect();
      const area = el.closest('main').getBoundingClientRect();
      return box.bottom <= area.bottom && box.right <= area.right && box.left >= area.left;
    });
    assert.ok(fits, '小窗口的引导操作应完整可见');
  };
  await click(page, '看原话');
  await actionsVisible();
  await click(page, '完成示例');
  await click(page, '撤销');
  await click(page, '长按完成');
  const check = page.getByRole('button', {name:'长按完成示例'});
  await check.click();
  await page.getByText(/再按久一点/).waitFor();
  await check.hover();
  await page.mouse.down();
  await page.getByRole('button', {name:'撤销完成',exact:true}).waitFor();
  await page.mouse.up();
  await click(page, '撤销');
  await click(page, '横划标题');
  const title = await page.locator('.wp-demo-title').boundingBox();
  await page.mouse.move(title.x+12,title.y+12);
  await page.mouse.down();
  await page.mouse.move(title.x+160,title.y+12,{steps:12});
  await page.mouse.up();
  await click(page, '撤销');
  await page.locator('.wp-demo-quote').waitFor();
  await click(page, '单击完成');
  await click(page, '连接微信');
  await page.locator('.wp-consent input').check();
  await actionsVisible();
  await click(page, '下一步');
  const key = page.locator('input[type=password]');
  await key.fill('offline-scripted');
  await click(page, '测试并保存');
  await page.getByText('网络不通', { exact: true }).waitFor();
  await key.fill('synthetic-example');
  await click(page, '测试并保存');
  await click(page, '下一步，选择会话');

  const selected = page.locator('.wp-group-main input:checked');
  await selected.first().waitFor();
  const before = await selected.count();
  await selected.first().click();
  assert.equal((await cfg(page)).groups.filter(group => group.selected).length, before);
  await page.locator('.wp-group-alias').first().fill('例子昵称，校对人');
  const range = page.getByRole('combobox', { name: '首次读取范围' });
  await range.click();
  await page.getByRole('option', { name: '最近 7 天', exact: true }).click();
  assert.equal((await range.innerText()).trim(), '最近 7 天');
  await page.getByRole('button', { name: /确认范围（\d+ 个会话）/ }).click();
  const start = page.getByRole('button', { name: '开始读取', exact: true });
  await start.waitFor();
  const saved = await cfg(page);
  assert.equal(saved.read.firstDays, 7);
  assert.equal(saved.groups.filter(group => group.selected).length, before - 1);
  assert.ok(saved.groups.some(group => group.myAliases.includes('校对人')));
  await start.click();
  // 模拟读取按会话串行运行，每个会话有六个 260 ms 的阶段。
  await page.locator('.wp-cov-list').waitFor({ timeout: 5000 + before * 6 * 260 });
  const state = await page.evaluate(() => window.__wepulseMock.invoke('read_state', {}));
  assert.equal(state.trigger, 'initial');
  assert.equal(state.running, false);
  assert.equal(state.doneGroups, state.totalGroups);
  assert.equal(await page.locator('.wp-cov-item').count(), state.totalGroups);
  await click(page, '打开待办清单');
  await page.waitForURL(/win=panel/);
  await page.getByRole('button', { name: '更多工具与视图' }).waitFor();
  // 模拟页面重新导航会重置内存配置，日常操作用已完成引导的样本。
  await page.goto('/?win=settings&section=wechat&mock=panel');
  await page.getByText('最近整理情况与漏读补查', { exact: true }).click();
  await click(page, '选最近 3 天');
  assert.ok(await page.locator('fieldset input:checked').count() >= 1);
  await click(page, '开始补读');
  await click(page, '停止补读');
  await page.getByText('已请求停止补读。', { exact: true }).waitFor();

  await click(page, '隐私与备份');
  await page.locator('.wp-switch input').first().click();
  await page.getByText(/已关闭微信读取与 AI 自动整理/).waitFor();
  const revoked = await cfg(page);
  assert.equal(revoked.privacy.wxRiskAccepted, false);
  assert.equal(revoked.privacy.modelNoticeAccepted, false);
  assert.equal(revoked.read.mode, 'manual');
}

async function checkConnection(page, scenario, heading) {
  await click(page, '连接微信');
  const status = page.locator('h3', { hasText: heading });
  await status.waitFor();
  assert.equal(await page.locator('.wp-consent input').count(), scenario === 'ok' ? 1 : 0);
  if (scenario === 'needpath') {
    const input = page.locator('#wp-storage');
    for (const [path, message] of [['D:\\...', '被省略'], ['D:\\missing', '找不到这个文件夹'], ['D:\\invalid', '没有微信记录']]) {
      await input.fill(path);
      await click(page, '保存并检测');
      await page.locator('.wp-pathguide .wp-error', { hasText: message }).waitFor();
    }
    await input.fill('D:\\Documents\\xwechat_files');
    await click(page, '保存并检测');
    await page.locator('.wp-consent').waitFor();
    await click(page, '查看存储位置图解');
    await page.getByRole('button', { name: /自动/ }).click();
    await status.waitFor();
  }
  await click(page, '重新检测');
  await status.waitFor();
}

async function settings(page) {
  await page.goto('http://127.0.0.1:53821/?win=settings&section=display&mock=panel');
  for (const title of ['外观与皮肤', '微信与群聊', 'AI 与密钥', '提醒', '昵称与规则', '隐私与备份', '历史与文章']) {
    await click(page.locator('nav'), title);
    await page.locator('h2', { hasText: title }).first().waitFor();
    const over = await page.locator('main').evaluate(el => el.scrollWidth - el.clientWidth);
    assert.ok(over <= 1, title + ' 页面发生横向溢出');
    if (title === 'AI 与密钥') {
      await page.getByText('设置每天 / 每月最多花多少（可选）', { exact: true }).click();
      const daily = page.locator('[name=daily]');
      const previous = (await cfg(page)).usage.capDailyCalls;
      await daily.fill('');
      await click(page, '保存用量上限');
      await page.getByText(/请填写非负整数/).waitFor();
      assert.equal((await cfg(page)).usage.capDailyCalls, previous);
      await daily.fill('15');
      await click(page, '保存用量上限');
      await page.getByText(/花费保护上限已保存/).waitFor();
      await click(page, '清除密钥');
      await click(page, '取消');
    } else if (title === '提醒') {
      await click(page, '暂停 30 分钟');
      await click(page, '恢复提醒');
    } else if (title === '外观与皮肤') {
      const offset = page.locator('.wp-anchor-row input[type=number]');
      await offset.fill('-120');
      await offset.blur();
      await offset.fill('-2001');
      await offset.blur();
      await page.getByText(/已保留原位置/).waitFor();
      assert.equal(await offset.inputValue(), '-120');
    } else if (title === '隐私与备份') {
      await click(page, '移除…');
      await page.getByText('确认移除').waitFor();
      await click(page, '取消');
    }
  }
}

async function reminderScope(page) {
  await page.goto('http://127.0.0.1:53821/?win=island&mock=ok');
  const rest = page.locator('.wp-strip, .wp-capsule').first();
  const card = page.locator('.wp-toast-title');
  await rest.waitFor();
  // 用模拟窗口总线发送桌面事件。三秒内必须解除，避免将九秒自然消失误计为通过。
  const send = (name, payload, state) => page.evaluate(event => {
    const bus = new BroadcastChannel('wepulse-mock-bus');
    bus.postMessage(event);
    bus.close();
  }, { name: 'wp://' + name, payload, state });
  const group = (await cfg(page)).groups.find(g => g.selected && !g.paused);
  assert.ok(group);
  const toast = async (groupId = group.id) => {
    const title = groupId ? '群待办' : '个人手记';
    await send('toast', { todoId: title, title, groupId });
    await page.getByText(title, { exact: true }).first().waitFor({ timeout: 3000 });
    assert.equal(await card.textContent(), title);
  };
  const cleared = async () => {
    await card.waitFor({ state: 'detached', timeout: 3000 });
    await rest.waitFor({ timeout: 3000 });
  };
  for (const change of [{ paused: true }, { selected: false }, { policy: 'paused' }, null]) {
    await toast();
    await send('todos-changed', { reason: change ? 'scope' : 'groupRemoved', changedIds: [] },
      { groups: change ? [{ ...group, ...change }] : [] });
    await cleared();
    await send('todos-changed', { reason: 'scope', changedIds: [] }, { groups: [group] });
  }
  const base = await cfg(page);
  for (const patch of [{ privacy: { wxRiskAccepted: false } }, { reminders: { enabled: false } },
    { reminders: { highUrgencyCard: false } }, { display: { mode: 'trayOnly' } }]) {
    await toast();
    const section = Object.keys(patch)[0];
    await send('settings-changed', {}, { cfg: { ...base, [section]: { ...base[section], ...patch[section] } } });
    await cleared();
    await send('settings-changed', {}, { cfg: base });
  }
  await toast(null);
  await send('todos-changed', { reason: 'groupRemoved', changedIds: [] }, { groups: [] });
  await page.waitForTimeout(300);
  assert.equal(await card.textContent(), '个人手记');
  await click(page.getByRole('alertdialog'), '忽略');
  await cleared();
}

async function main() {
  const { createServer } = await import('vite');
  const server = await createServer({ mode: 'mock', server: { host: '127.0.0.1', port: 53821, strictPort: true } });
  let browser;
  const errors = [];
  try {
    await server.listen();
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const open = async (scenario, daily = false, colorScheme = 'light') => {
      const viewport = colorScheme === 'light' ? { width: 720, height: 560 } : { width: 880, height: 720 };
      const page = await browser.newPage({ viewport, colorScheme, baseURL: server.resolvedUrls.local[0] });
      page.on('pageerror', error => errors.push(error.message));
      page.setDefaultTimeout(15000);
      await page.goto('http://127.0.0.1:53821/?win=settings&mock=' + scenario + (daily ? '&section=wechat' : ''));
      await page.locator('h2').first().waitFor();
      assert.equal(await page.evaluate(() => window.__wepulseMock?.getScenario()), scenario);
      return page;
    };

    const first = await open('ok');
    await onboarding(first);
    await first.close();
    const scenarios = {
      multiwx: '多个账号目录', unreadable: '暂时无法读取', needpath: '还没找到聊天记录', notlogged: '尚未识别到账号',
      nowx: '请先登录', stoppedwx: '尚未启动', uninstalledwx: '未检测到电脑版微信', wxversion: '暂不支持',
      security: '安全保护', ok: '已找到微信账号',
    };
    for (const [scenario, heading] of Object.entries(scenarios)) {
      const page = await open(scenario);
      await checkConnection(page, scenario, heading);
      await page.close();
    }
    for (const theme of ['light', 'dark']) {
      const page = await open('ok', true, theme);
      await settings(page);
      await page.close();
    }
    const island = await browser.newPage();
    island.on('pageerror', error => errors.push(error.message));
    island.setDefaultTimeout(5000);
    await reminderScope(island);
    await island.close();
    assert.deepEqual(errors, []);
    console.log('通过 Edge 模拟验证，含首次设置、10 种微信状态、明暗设置页和提醒卡撤回。');
  } finally {
    try { await browser?.close(); } finally { await server.close(); }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
