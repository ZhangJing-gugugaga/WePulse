// 嵌入 library.native.cjs 的隔离 Windows 测试。只在回环端口接收随机测试值和合成会话。
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {randomUUID} = require('node:crypto');
const http = require('node:http');

module.exports = async function verifyModelSettings({p,nav,click,win}) {
  const key = randomUUID();
  const requests = [];
  const server = http.createServer(async (req, res) => {
    try {
      let data = '';
      for await (const chunk of req) data += chunk;
      const body = JSON.parse(data);
      assert.ok(!data.includes(key) && !data.includes('未选中的测试原话'));
      if (req.url === '/v1/messages') {
        assert.ok(req.headers['x-api-key'] === key && !req.headers.authorization);
        assert.equal(body.messages[0].content, 'ping');
        requests.push('anthropic');
        res.end(JSON.stringify({role:'assistant',stop_reason:'end_turn',content:[{type:'text',text:'{}'}]}));
        return;
      }
      assert.equal(req.url, '/v1/responses');
      assert.ok(req.headers.authorization === 'Bearer ' + key && !req.headers['x-api-key']);
      assert.equal(body.store, false);
      const ping = body.input === 'ping';
      if (!ping) {
        const payload = JSON.parse(body.input);
        assert.ok(payload.messages.length > 0 && payload.messages[0].n === 1);
        assert.ok(payload.question.includes('总结'));
      }
      requests.push(ping ? 'responses' : 'summary');
      const text = ping ? '{}' : JSON.stringify({points:[{text:'合成会话摘要',sources:[1]}]});
      res.end(JSON.stringify({status:'completed',output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text}]}]}));
    } catch {
      requests.push('invalid');
      res.writeHead(400); res.end('{}');
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    const base = 'http://127.0.0.1:' + server.address().port + '/v1';
    await nav('AI 助手');
    await p.getByText('连接已配置的模型').waitFor();
    const question = p.getByLabel('向聊天记录提问');
    await question.fill('帮我核对');
    await p.keyboard.insertText('＠');
    await p.getByRole('combobox',{name:'搜索群聊或私聊'}).waitFor();
    await p.keyboard.press('Escape');
    assert.ok(await question.evaluate(el => el === document.activeElement));
    assert.equal(await question.inputValue(),'帮我核对');
    await question.fill('');
    await click(p,'本机记忆');
    await p.locator('.as-threads:focus').waitFor();
    await p.keyboard.press('Escape');
    await p.locator('.as-recent:focus').waitFor();
    await p.getByTitle('打开 AI 与密钥设置').click();
    const settings = await win('settings');
    await settings.getByRole('heading',{name:'AI 与密钥',exact:true}).waitFor();
    const input = settings.getByLabel('API 密钥',{exact:true});
    const url = settings.locator('.wp-protocol-url');
    const protocol = settings.getByLabel('请求协议');
    const save = async () => {
      await click(settings,'保存接口配置');
      await settings.getByRole('button',{name:'取消更改'}).waitFor({state:'hidden'});
      await settings.locator('input[aria-label="API 密钥"]:enabled').waitFor();
      assert.equal((await input.inputValue()).length, 0);
      assert.equal(await settings.locator('.wp-test-result--ok').count(), 0);
    };
    const verify = async () => {
      await input.fill(key);
      await click(settings,'测试并保存');
      await settings.locator('.wp-test-result--ok').waitFor();
    };
    await input.fill(randomUUID());
    await click(settings,'自定义');
    await protocol.selectOption('anthropic');
    await settings.getByLabel('接口地址（Base URL）').fill(base);
    await settings.getByLabel('模型名称（Model）').fill('trial');
    assert.ok(await input.isDisabled());
    assert.equal(await url.textContent(),base+'/messages');
    await save();
    await verify();
    await click(settings,'Gemini');
    assert.ok((await url.textContent()).endsWith(':generateContent'));
    await click(settings,'取消更改');
    assert.equal(await url.textContent(),base+'/messages');
    assert.ok(await settings.locator('.wp-test-result--ok').isVisible());
    for(const [label,expected] of [['OpenCode Go','https://opencode.ai/inference/go/openai/v1'],['CLIProxyAPI','http://127.0.0.1:8317/v1']]){
      await click(settings,label);
      assert.equal(await url.textContent(),expected+'/chat/completions');
      assert.ok(await input.isDisabled());
      await settings.getByText('接口更改尚未生效').waitFor();
      assert.ok(await settings.getByRole('button',{name:'清除密钥',exact:true}).isDisabled());
      assert.equal(await settings.locator('.wp-test-result--ok,.wp-key-status.is-ready').count(),0);
      if(label==='CLIProxyAPI'){
        await settings.getByText(/代理可能把聊天文字转发给上游服务/).waitFor();
        if(process.env.WEPULSE_SCREEN_DIR)await settings.screenshot({path:require('node:path').join(process.env.WEPULSE_SCREEN_DIR,'proxy-preview.png')});
      }
      await click(settings,'取消更改');
      assert.equal(await url.textContent(),base+'/messages');
      assert.ok(await settings.locator('.wp-test-result--ok').isVisible());
    }
    assert.deepEqual(requests,['anthropic']);
    await click(settings,'自定义');
    await protocol.selectOption('responses');
    await save();
    assert.equal(await url.textContent(),base+'/responses');
    await verify();
    await click(settings,'查看 AI 整理授权');
    const allow = settings.getByLabel('允许把勾选会话的文字发给上面的 AI 服务整理待办');
    assert.ok(!await allow.isChecked());
    await allow.click();
    await p.getByText('想从聊天里找什么？').waitFor();
    await click(p,'总结聊天');
    await p.getByRole('alertdialog').waitFor();
    assert.deepEqual(requests,['anthropic','responses']);
    await click(p,'确认发送');
    await p.getByText('合成会话摘要',{exact:false}).first().waitFor();
    assert.equal(await p.locator('.as-source').count(),1);
    assert.deepEqual(requests,['anthropic','responses','summary']);
    await allow.click();
    await p.getByText('连接已配置的模型').waitFor();
    await click(settings,'AI 与密钥');
    await click(settings,'自定义');
    await protocol.selectOption('gemini');
    await save();
    const state = await settings.evaluate(() => window.__TAURI_INTERNALS__.invoke('key_status'));
    assert.ok(!state.present && !state.lastResult);
    console.log('PASS native service preview, cancel, reverify, consent, summary, citations, revoke and disable old key');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
};
