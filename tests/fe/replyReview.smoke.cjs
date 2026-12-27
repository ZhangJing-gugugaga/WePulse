// 在本机 Edge 和合成会话上核对可见行为。真实文件解析由 Rust chat_file 测试覆盖。
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const click = (p, name) => p.getByRole('button', { name, exact: true }).click();
const history = '/?mock=panel&win=settings&section=history';

async function run() {
  const { createServer } = await import('vite');
  const server = await createServer({ mode: 'mock', server: { host: '127.0.0.1', port: 0 } });
  let browser;
  try {
    await server.listen();
    const baseURL = server.resolvedUrls.local[0];
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ baseURL, viewport: { width: 760, height: 620 } });
    const errors = [];
    context.on('page', tab => {
      tab.on('pageerror', err => errors.push(err.message));
      tab.on('console', msg => {
        if (msg.text().includes('[ipc]') && msg.text().includes(' fail ')) errors.push(msg.text());
      });
    });
    context.setDefaultTimeout(9000);
    const panel = await context.newPage();
    await panel.goto('/?mock=panel&win=panel');
    await click(panel, '更多工具与视图');
    const opened = context.waitForEvent('page');
    await click(panel, '查原话与待回复');
    const p = await opened;
    await p.getByPlaceholder('搜原话里的词').fill('新版报价');
    const hit = p.locator('.wp-msg').filter({ hasText: '明天上午十点前发新版报价' });
    await hit.locator('mark').waitFor();
    await click(hit, '查看关联待办');
    await click(hit, '打开待办 · 发新版报价');
    await p.locator('.wp-detail-title').filter({hasText:'发新版报价'}).waitFor();
    console.log('桌面更多 → 关键词高亮 → 已关联待办详情通过');
    await p.goto(history);
    await click(p,'导入聊天记录');
    await p.getByText(/选择单个微信会话的 ChatLab JSON 或 JSONL/).waitFor();
    assert.equal(await p.getByText(/Alpha 导出中心/).count(), 0);
    await click(p,'关闭并清空临时内容');
    await click(p, '等我回复');
    const review = p.locator('.wp-msg').filter({ hasText: '评审时间能确认吗' });
    await click(review, '查看引用');
    await p.getByText(/评审暂定明天下午三点/).waitFor();
    await click(review, '忽略');
    await p.getByText('共 1 条待核对').waitFor();
    assert.equal(await review.count(), 0);
    await p.reload();
    await click(p, '等我回复');
    await p.getByText('共 1 条待核对').waitFor();
    assert.equal(await review.count(), 0);
    await click(p, '全部原话');
    await p.getByText('@阿远 评审时间能确认吗？').waitFor();
    console.log('导入入口、引用、忽略、重载后保留原话通过');
    await click(p, '等对方回复');
    await click(p, '核对并添加');
    await p.getByLabel('待办标题').fill('跟进联调排期');
    await click(p, '加入需跟进');
    await p.getByText('当前范围内没有待核对的回复').waitFor();
    await click(p, '打开待办');
    await p.locator('.wp-detail-title').filter({hasText:'跟进联调排期'}).waitFor();
    const fresh = await context.newPage();
    await fresh.goto(history);
    await click(fresh,'等对方回复');
    await fresh.getByText('当前范围内没有待核对的回复').waitFor();
    await click(fresh,'等我回复');
    await fresh.getByText('@阿远 明天可以演示吗？').waitFor();
    await click(fresh,'核对并添加');
    await fresh.getByLabel('待办标题').fill('回复演示时间');
    await click(fresh,'加入待我处理');
    await fresh.getByText('当前范围内没有待核对的回复').waitFor();
    await click(fresh,'打开待办');
    await fresh.locator('.wp-detail-title').filter({hasText:'回复演示时间'}).waitFor();
    await p.locator('.wp-detail-title').filter({hasText:'跟进联调排期'}).waitFor();
    assert.deepEqual(errors, []);
    console.log('双向确认、候选移除和打开新待办通过');
  } finally {
    await browser?.close();
    await server.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
