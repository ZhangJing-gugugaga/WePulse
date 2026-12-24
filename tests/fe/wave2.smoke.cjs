// 与 settings.smoke.cjs 相同的本地 Edge + Vite mock 测试，不启动桌面宿主。
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');

async function main() {
  const { createServer } = await import('vite');
  const server = await createServer({ mode: 'mock', server: { host: '127.0.0.1', port: 53827, strictPort: true } });
  await server.listen();
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const errors = [];
    const page = await browser.newPage({ viewport: { width: 380, height: 480 } });
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(12000);
    const visit = async query => page.goto('http://127.0.0.1:53827/?' + query, { timeout: 90000 });
    const button = name => page.getByRole('button', { name, exact: true }).first();
    await visit('mock=panel');
    await button('新增待办').waitFor();
    const input = page.locator('.wp-quickadd input');
    assert.equal(await input.count(), 0);
    await button('新增待办').click();
    await input.fill('核对原型清单');
    await input.press('Enter');
    await input.waitFor({ state: 'detached' });
    await page.getByText('核对原型清单', { exact: true }).first().waitFor();
    await page.keyboard.press('Control+n');
    await input.waitFor();
    await page.keyboard.press('Escape');
    await input.waitFor({ state: 'detached' });
    await page.keyboard.press('Control+f');
    await page.locator('.wp-find input').fill('林晓');
    await page.getByText('把评审原型发给林晓').first().waitFor();
    await page.keyboard.press('Escape');
    await button('更多工具与视图').click();
    await button('公众号文章').click();
    await page.locator('.wp-article').first().waitFor();
    assert.equal(await page.locator('.wp-article').count(), 3);
    await page.locator('.wp-article-head').first().click();
    await page.getByRole('button', { name: '加入待办', exact: true }).first().click();
    await page.getByText('✓ 已加入待办').first().waitFor();
    await visit('mock=articles');
    await page.locator('.wp-article-head').first().click();
    await page.getByText('里面提到要做的事').first().waitFor();
    await visit('win=settings&section=wechat&mock=panel');
    await button('私聊').click();
    await page.locator('.wp-group-list .wp-group-name').first().waitFor();
    assert.equal(await page.locator('.wp-group-list .wp-group-name').count(), 1);
    await page.clock.install();
    for (const scenario of ['detached', 'toast']) {
      await page.mouse.move(370, 460);
      await visit('mock=' + scenario);
      const target = page.locator(scenario === 'toast' ? '.wp-toast' : '.wp-float-tools');
      await target.waitFor();
      await target.hover();
      await page.clock.fastForward(21000);
      assert.ok(await target.isVisible());
      await page.mouse.move(370, 460);
      await page.locator('.wp-dwell').waitFor({ state: 'attached' });
      await page.clock.fastForward(19000);
      assert.ok(await target.isVisible());
      await page.clock.fastForward(1100);
      await target.waitFor({ state: 'detached' });
    }
    assert.deepEqual(errors, []);
    console.log('PASS panel, Ctrl+N/F, Esc, save, articles, private filter, detached and toast hover/reset/expiry');
  } finally {
    await browser?.close();
    await server.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
