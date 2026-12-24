// 仅给本机 Vite mock 注入故障，不改生产代码，不向外部服务发请求。
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const click = (p, name) => p.getByRole('button', { name, exact: true }).first().click();
async function faults(page, patch) {
  await page.evaluate(next => { window.faults = next; }, patch);
}
async function send(page, name, payload) {
  await page.evaluate(event => {
    const bus = new BroadcastChannel('wepulse-mock-bus');
    bus.postMessage(event);
    bus.close();
  }, { name: 'wp://' + name, payload });
}
async function actions(open) {
  const page = await open('island');
  await page.locator('.wp-strip,.wp-capsule').first().waitFor();
  await page.waitForFunction(() => window.calls?.includes('island_state'));
  const card = page.locator('.wp-toast');
  for (const [cmd, button, todoId] of [['todo_complete','完成','t-quote'], ['todo_postpone','1 小时后提醒','t-promise']]) {
    await faults(page, { [cmd]: 'fail' });
    await send(page, 'toast', { todoId, title: '保存失败测试' });
    await click(page, button);
    await card.getByRole('alert').waitFor({ timeout: 1800 });
    await faults(page, {});
    await click(page, button);
    await card.waitFor({ state: 'detached', timeout: 2000 });
    const item = await page.evaluate(id => window.__wepulseMock.invoke('todo_get', { id }), todoId);
    if (cmd === 'todo_complete') assert.equal(item.status, 'done');
    else assert.ok(item.postponeUntil);
  }
  await faults(page, { todo_complete: 700 });
  await send(page, 'toast', { todoId: 't-follow', title: '保存中' });
  await click(page, '完成');
  await card.getByText('正在保存…').waitFor();
  assert.equal(await card.locator('button:disabled').count(), 3);
  await send(page, 'toast', { todoId: 't-confirm', title: '另一条提醒' });
  await page.waitForFunction(async () => (await window.__wepulseMock.invoke('todo_get', { id: 't-follow' })).status === 'done');
  await card.getByText('另一条提醒').waitFor();
  await page.close();
}

async function editing(open) {
  const page = await open('island');
  const capsule = page.locator('.wp-strip,.wp-capsule').first();
  await capsule.click();
  const input = page.locator('.wp-quickadd-input');
  await input.fill('尚未提交的手记');
  const row = page.locator('.wp-row-title[title="发新版报价"]').first();
  await row.click();
  await click(page, '修改');
  const title = page.getByLabel('标题', { exact: true });
  await title.fill('更新报价并复核币种');
  await send(page, 'toast', { todoId: 't-confirm', title: '不应打断编辑' });
  await send(page, 'todos-changed', { reason: 'clock', changedIds: [] });
  await page.waitForFunction(() => window.calls.filter(name => name === 'todo_get').length >= 2);
  assert.equal(await page.locator('.wp-toast').count(), 0);
  assert.equal(await title.inputValue(), '更新报价并复核币种');
  await page.keyboard.press('Escape');
  await row.click();
  assert.equal(await title.inputValue(), '更新报价并复核币种');
  await click(page, '取消');
  const read = () => page.evaluate(() => window.__wepulseMock.invoke('todo_get', { id: 't-quote' }));
  const original = await read();
  await click(page, '推迟');
  await click(page, '自定义时间');
  const date = page.getByLabel('自定义时间', { exact: true });
  await date.fill('2000-01-01T01:00');
  await page.getByText('请选择未来时间').waitFor();
  assert.equal(await page.getByRole('button', { name: '确定', exact: true }).isEnabled(), false);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '自定义时间' }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.wp-postpone').waitFor({ state: 'detached' });
  for (const label of ['1 小时后', '明天上午', '自定义时间']) {
    const previous = await read();
    await click(page, '推迟');
    await click(page, label);
    if (label === '自定义时间') {
      await date.fill('2099-09-03T16:30');
      await click(page, '确定');
    }
    await page.waitForFunction(async old => {
      const current = await window.__wepulseMock.invoke('todo_get', { id: 't-quote' });
      return current.postponeUntil !== old;
    }, previous.postponeUntil);
    assert.equal((await read()).dueAtLocal, original.dueAtLocal);
  }
  await page.evaluate(() => window.__wepulseMock.invoke('cfg_patch', { patch: { reminders: { offWork: '00:00' } } }));
  await click(page, '推迟');
  await page.getByRole('button', { name: /今天下班前.*已过/ }).waitFor();
  assert.equal(await page.getByRole('button', { name: /今天下班前/ }).isEnabled(), false);
  await page.keyboard.press('Escape');
  await click(page, '返回清单');
  await input.waitFor();
  await page.keyboard.press('Escape');
  await capsule.click();
  assert.equal(await input.inputValue(), '尚未提交的手记');
  assert.equal(await page.locator('.wp-toast').count(), 0);
  await page.close();
}

async function recovery(open) {
  const settings = await open('settings&section=wechat', { cfg_get: 'fail' });
  await settings.getByRole('button', { name: '重新加载', exact: true }).waitFor();
  await faults(settings, { groups_list: 'fail', wx_detect: 'hang' });
  await click(settings, '重新加载');
  await settings.getByText(/检测用时较长/).waitFor();
  await settings.getByText(/检测暂时没有完成/).waitFor({ timeout: 16000 });
  await faults(settings, {});
  await click(settings, '重新加载会话列表');
  await click(settings, '重新检测');
  await settings.locator('h3', { hasText: '已找到微信账号' }).waitFor();
  await faults(settings, { rules_list: 'fail' });
  await click(settings, '昵称与规则');
  await settings.getByRole('button', { name: '重新加载规则' }).waitFor();
  await faults(settings, {});
  await click(settings, '重新加载规则');
  await settings.getByRole('alert').waitFor({ state: 'detached' });
  assert.ok(!await settings.evaluate(() => window.calls.includes('todo_list')));
  await settings.close();

  const history = await open('history', { msg_search: 'fail' });
  await history.getByRole('alert').waitFor();
  await faults(history, {});
  await click(history, '查找');
  const dates = history.locator('input[type=datetime-local]');
  await dates.nth(0).fill('2026-12-10T10:00');
  await dates.nth(1).fill('2026-12-09T10:00');
  await history.getByText(/开始时间晚于结束时间/).waitFor();
  await dates.nth(0).fill('');
  await dates.nth(1).fill('');
  await history.getByPlaceholder('搜原话里的词').fill('绝无匹配的合成查询-9401');
  await history.getByText('没有找到符合条件的原话').waitFor();
  await history.getByPlaceholder('搜原话里的词').fill('');
  await history.locator('.wp-msg-actions button').first().click();
  const draft = history.getByLabel('待办标题');
  await draft.fill('把确认稿发给同事');
  await faults(history, { todo_rebuild_from_message: 'fail' });
  await click(history, '保存为待办');
  await history.getByRole('alert').waitFor();
  assert.equal(await draft.inputValue(), '把确认稿发给同事');
  await faults(history, {});
  await click(history, '保存为待办');
  await history.getByText('已补建为待办').waitFor();
  await history.close();

  const note = await open('note&todoId=t-quote', { todo_get: 'fail' });
  await note.getByRole('button', { name: '重试' }).waitFor();
  await faults(note, {});
  await click(note, '重试');
  await note.getByText('发新版报价').waitFor();
  assert.ok(!await note.evaluate(() => window.calls.includes('todo_list')));
  await click(note, '完成');
  await click(note, '撤销完成');
  await note.getByRole('button', { name: '完成', exact: true }).waitFor();
  await note.close();

  const island = await open('island', { todo_list: 5900 });
  await island.locator('.wp-strip,.wp-capsule').first().click();
  await island.getByText(/读取用时较长/).waitFor();
  await faults(island, { todo_list: 'fail' });
  await click(island, '重新加载');
  await island.locator('.wp-error[role=alert]').waitFor();
  await faults(island, { todo_get: 'fail' });
  await click(island, '重新加载');
  const row = island.locator('.wp-row-title').first();
  await row.click();
  await island.locator('.wp-error-next').waitFor();
  await click(island, '返回清单');
  await faults(island, {});
  await row.click();
  await island.locator('.wp-detail').waitFor();
  await click(island, '返回清单');
  await row.waitFor();
  await island.close();
}

async function main() {
  const { createServer } = await import('vite');
  const server = await createServer({
    mode: 'mock', server: { host: '127.0.0.1', port: 53822, strictPort: true },
    plugins: [{
      name: 'recovery-fixtures', enforce: 'pre',
      transform(code, id) {
        if (!id.endsWith('/src/ipc/mock.ts')) return;
        const marker = 'const handler = handlers[cmd] as';
        assert.ok(code.includes(marker));
        return code.replace(marker, `
          (window.calls ??= []).push(cmd);
          window.faults ??= JSON.parse(new URLSearchParams(location.search).get('faults') || '{}');
          const mode = window.faults[cmd];
          if (typeof mode === 'number') await new Promise(resolve => setTimeout(resolve, mode));
          if (mode === 'fail') throw makeAppError('NOT_FOUND', '模拟故障');
          if (mode === 'hang') return new Promise(() => {});
          ${marker}`);
      },
    }],
  });
  let browser;
  const errors = [];
  try {
    await server.listen();
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const open = async (win, initial = {}) => {
      const p = await browser.newPage({ viewport: { width: 760, height: 620 } });
      p.on('pageerror', e => errors.push(e.message));
      p.setDefaultTimeout(6000);
      await p.goto('http://127.0.0.1:53822/?mock=ok&win=' + win + '&faults=' + encodeURIComponent(JSON.stringify(initial)));
      return p;
    };
    await actions(open);
    await editing(open);
    await recovery(open);
    assert.deepEqual(errors, []);
    console.log('通过 Edge 操作失败与恢复测试。');
  } finally {
    try { await browser?.close(); } finally { await server.close(); }
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
