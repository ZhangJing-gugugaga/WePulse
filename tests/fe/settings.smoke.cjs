// 手动运行的 Edge 组件验证。仅打开本机 Vite mock，不请求 Tauri 或真实微信。
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const click = (page, name) => page.getByRole('button', { name, exact: true }).first().click();
const cfg = page => page.evaluate(() => window.__wepulseMock.invoke('cfg_get', {}));

async function onboarding(page) {
  await click(page, '看原话');
  await click(page, '完成示例');
  await click(page, '撤销');
  await click(page, '连接微信');
  await page.locator('.wp-consent input').check();
  await click(page, '下一步');
  const key = page.locator('input[type=password]');
  await key.fill('offline-scripted');
  await click(page, '测试并保存');
  await page.getByText('网络不通', { exact: true }).waitFor();
  await key.fill('synthetic-example');
  await click(page, '测试并保存');
  await click(page, '确认外发范围，下一步');

  const selected = page.locator('.wp-group-main input:checked');
  await selected.first().waitFor();
  const before = await selected.count();
  await selected.first().click();
  assert.equal((await cfg(page)).groups.filter(group => group.selected).length, before);
  await page.locator('.wp-group-alias').first().fill('例子昵称，校对人');
  await page.locator('.wp-step select').selectOption('7');
  await page.getByRole('button', { name: /确认范围/ }).click();
  const start = page.getByRole('button', { name: '开始读取', exact: true });
  await start.waitFor();
  const saved = await cfg(page);
  assert.equal(saved.read.firstDays, 7);
  assert.equal(saved.groups.filter(group => group.selected).length, before - 1);
  assert.ok(saved.groups.some(group => group.myAliases.includes('校对人')));
  await start.click();
  await page.locator('.wp-cov-list').waitFor();
  const state = await page.evaluate(() => window.__wepulseMock.invoke('read_state', {}));
  assert.equal(state.trigger, 'initial');
  await click(page, '打开待办清单');
  await click(page, '填入回溯');
  assert.equal(await page.locator('fieldset input:checked').count(), 1);
  await click(page, '开始回溯');
  await click(page, '停止回溯');
  await page.getByText('已请求停止回溯。', { exact: true }).waitFor();

  await click(page, '隐私与备份');
  await page.locator('.wp-switch input').first().click();
  await page.getByText(/已撤回本机读取/).waitFor();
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
  for (const title of ['微信与读取', '密钥与用量', '身份与规则', '提醒', '桌面显示', '隐私与备份', '本地历史', '高级设置']) {
    await click(page.locator('nav'), title);
    await page.locator('h2', { hasText: title }).waitFor();
    const over = await page.locator('main').evaluate(el => el.scrollWidth - el.clientWidth);
    assert.ok(over <= 1, title + ' 页面发生横向溢出');
    if (title === '密钥与用量') {
      const daily = page.locator('[name=daily]');
      const previous = (await cfg(page)).usage.capDailyCalls;
      await daily.fill('');
      await click(page, '保存用量上限');
      await page.getByText(/请分别填写/).waitFor();
      assert.equal((await cfg(page)).usage.capDailyCalls, previous);
      await daily.fill('15');
      await click(page, '保存用量上限');
      await page.getByText(/已使用 80%/).waitFor();
      await click(page, '清除密钥');
      await click(page, '取消');
      await click(page, '清除密钥');
      await click(page, '确认清除');
      await page.getByRole('button', { name: '清除密钥' }).waitFor({ state: 'detached' });
    } else if (title === '提醒') {
      await click(page, '暂停 30 分钟');
      await click(page, '恢复提醒');
    } else if (title === '桌面显示') {
      const offset = page.locator('input[type=number]');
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
    } else if (title === '高级设置') {
      await page.locator('input').first().fill('https://example.invalid/?user=test');
      await click(page, '保存');
      await page.getByText(/请填写完整的服务地址/).waitFor();
    }
  }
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
      const page = await browser.newPage({ viewport, colorScheme });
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
    assert.deepEqual(errors, []);
    console.log('通过 Edge 模拟验证，含首次设置、10 种微信状态和明暗两套设置页。');
  } finally {
    try { await browser?.close(); } finally { await server.close(); }
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
