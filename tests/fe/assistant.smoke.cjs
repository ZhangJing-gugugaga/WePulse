// Edge 合成数据，覆盖助手会话范围、记忆和服务预览，不调用外部服务。
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

async function run() {
  const { createServer } = await import('vite');
  const server = await createServer({ mode: 'mock', server: { host: '127.0.0.1', port: 0, hmr: false } });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const p = await browser.newPage({ baseURL: server.resolvedUrls.local[0], viewport: { width: 1090, height: 730 } });
    p.setDefaultTimeout(10000);
    const errors = [];
    p.on('pageerror', err => errors.push(err.message));
    const button = name => p.getByRole('button', { name, exact: true });
    const shot = async name => {
      if (process.env.WEPULSE_SCREEN_DIR) await p.screenshot({ path: path.join(process.env.WEPULSE_SCREEN_DIR, 'assistant-' + name + '.png') });
    };
    const key = name => p.keyboard.press(name);
    const focused = async control => assert(await control.evaluate(el => el === document.activeElement));
    const check = async name => {
      await p.waitForTimeout(210);
      await shot(name);
      assert(await p.locator('.as-menu').evaluate(el => {
        const r = el.getBoundingClientRect(), css = getComputedStyle(el);
        return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight &&
          el.scrollWidth <= el.clientWidth && css.boxShadow !== 'none' && css.backgroundImage !== 'none';
      }), name);
    };
    await p.goto('/?win=library&mock=panel');
    await p.locator('.lb-session-list button').filter({hasText:'开发群'}).first().click();
    await button('会话内搜索').click();
    const kind=p.getByLabel('消息类型');
    await kind.selectOption('photo');
    await button('打开 AI 助手').waitFor();
    assert.equal(await button('总结会话').count(),0);
    await kind.selectOption('all');
    await p.getByLabel('检索正文').fill('演示吗');
    await button('选择日期').click();
    const today=await p.evaluate(()=>new Date().toLocaleDateString('sv-SE'));
    for(const name of ['开始日期','结束日期']){
      await button(name).click();
      const dialog=p.getByRole('dialog',{name});
      await dialog.getByLabel('手动输入日期').fill(today);
      await dialog.getByLabel('手动输入日期').press('Enter');
    }
    await button('总结会话').click();
    const confirm=p.getByRole('alertdialog');
    await confirm.getByText('开发群 · '+today+' 至 '+today+' · 含「演示吗」',{exact:true}).waitFor();
    await focused(confirm.getByRole('button',{name:'取消'}));
    await key('Escape');
    await confirm.waitFor({state:'hidden'});
    assert.equal(await p.getByLabel('只看含关键词的原话').inputValue(),'演示吗');
    assert.equal(await p.locator('.as-turn').count(),0);
    console.log('PASS chat summary carries dates and keyword, asks before sending, avoids broadening type filters');
    await button('AI 助手').click();
    const question = p.getByLabel('向聊天记录提问');
    const sessions = button('选择群聊或私聊');
    const recent = button('本机记忆');
    const search = p.getByRole('combobox', { name: '搜索群聊或私聊' });
    const active = p.locator('.as-menu [data-current=true]');
    const picker = p.getByRole('dialog', { name: '皮肤与明暗' });
    for (const mode of ['深色','浅色']) {
      for (const skin of ['glass','paper','board','vinyl','ink','print']) {
        await button('切换皮肤').click();
        await picker.getByRole('button',{ name:mode, exact:true }).click();
        await picker.locator('[data-sample=' + skin + ']').click();
        await key('Escape');
        await sessions.click();
        await focused(search);
        await check(mode + '-' + skin);
        await key('Escape');
        await focused(sessions);
      }
    }
    await p.setViewportSize({width:760,height:520});
    await question.fill('name');
    await p.keyboard.type('@example.com');
    assert.equal(await question.inputValue(),'name@example.com');
    await question.fill('帮我看');
    await p.keyboard.insertText('＠');
    await focused(search);
    await key('Escape');
    await focused(question);
    assert.equal(await question.inputValue(),'帮我看');
    await p.keyboard.insertText('@');
    await key('ArrowUp');
    assert.equal(await active.innerText(),'硬件联调交付群');
    await check('small');
    assert(await active.evaluate(el=>el.getBoundingClientRect().bottom<=el.parentElement.getBoundingClientRect().bottom+1));
    await search.fill('行政通知群');
    assert.equal(await p.getByRole('option').count(),0);
    await key('Enter');
    await focused(search);
    await search.fill('群');
    await key('ArrowDown');
    assert.equal(await active.innerText(),'开发群');
    await key('Enter');
    await focused(question);
    assert.equal(await p.locator('.as-tag').count(),2);
    await p.getByLabel('记住问答',{exact:true}).check();
    await button('总结聊天').click();
    await button('确认发送').click();
    await p.locator('.as-turn').waitFor();
    await recent.click();
    await check('history');
    await key('ArrowDown');
    await focused(p.locator('.as-threads button').first());
    await key('Escape');
    await focused(recent);
    for (const name of ['协作群','客户对接群','大客户华东合同群','商务报价结算群']) {
      await sessions.click();
      await search.fill(name);
      await key('Enter');
    }
    await sessions.click();
    await check('six');
    await search.fill('硬件联调');
    assert(await p.getByRole('option').isDisabled());
    await key('Enter');
    await focused(search);
    assert.equal(await p.locator('.as-tag').count(),6);
    await key('Tab');
    await search.waitFor({state:'hidden'});
    await recent.click();
    await key('ArrowDown');
    await key('Enter');
    await p.locator('.as-turn').waitFor();
    assert.equal(await p.locator('.as-tag').count(),2);
    await p.setViewportSize({width:880,height:720});
    await p.goto('/?win=settings&mock=panel&section=key');
    await button('CLIProxyAPI').click();
    await p.getByText('接口更改尚未生效').waitFor();
    await shot('preview');
    const details = p.locator('.wp-service-card summary');
    assert(await details.evaluate(el => {
      const css = getComputedStyle(el);
      return parseFloat(css.paddingLeft) >= 12 && parseFloat(css.paddingRight) >= 12 && el.clientHeight >= 36 &&
        getComputedStyle(el.closest('.wp-card')).borderTopWidth === '0px';
    }));
    await details.click();
    await p.getByLabel('请求协议').click();
    await p.waitForTimeout(210);
    await shot('protocol');
    await key('Escape');
    await button('取消更改').click();
    assert.deepEqual(errors,[]);
    console.log('PASS assistant menus, six skins, keyboard, scope limit, memory, service preview');
  } finally { await browser?.close(); await server.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
