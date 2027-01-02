// 嵌入 library.native.cjs 的隔离 Windows 测试。只在回环端口接收随机测试值和合成会话。
const assert = require('node:assert/strict');
const {once} = require('node:events');
const {randomUUID} = require('node:crypto');
const http = require('node:http');

module.exports = async function verifyModelSettings({p,nav,click,win,voice}) {
  const key = randomUUID();
  const requests = [];
  const server = http.createServer(async (req, res) => {
    try {
      if (req.url === '/v1/audio/transcriptions') {
        assert.ok(voice && req.headers.authorization === 'Bearer ' + key);
        const form=await new Response(req,{headers:{'content-type':req.headers['content-type']}}).formData();
        assert.deepEqual([...form.keys()].sort(),['file','model']);
        assert.equal(form.get('file').name,'voice.wav');
        assert.equal(form.get('file').type,'audio/wav');
        assert(Buffer.from(await form.get('file').arrayBuffer()).equals(voice));
        if(form.get('model')==='unsupported'){
          requests.push('unsupported');
          res.writeHead(404);res.end('unavailable');
          return;
        }
        assert.equal(form.get('model'),'custom-transcription');
        requests.push('voice');
        res.end(JSON.stringify({text:'请核对明天下午的会议时间'}));
        return;
      }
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
        assert.equal(payload.total,1);
        assert.ok(JSON.stringify(payload.messages).includes('下周请核对合同日期'));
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
    await nav('聊天记录');
    await p.locator('.lb-session-list button').filter({hasText:'交付计划群'}).click();
    await click(p,'会话内搜索');
    await p.getByLabel('检索正文').fill('核对合同');
    await click(p,'总结会话');
    const preview=p.getByRole('alertdialog');
    await preview.getByText(/交付计划群.*核对合同/).waitFor();
    assert.deepEqual(requests,['anthropic','responses']);
    await click(preview,'取消');
    assert.equal(await p.getByLabel('只看含关键词的原话').inputValue(),'核对合同');
    assert.deepEqual(requests,['anthropic','responses']);
    await click(p,'总结聊天');
    await p.getByRole('alertdialog').waitFor();
    assert.deepEqual(requests,['anthropic','responses']);
    await click(p,'确认发送');
    await p.getByText('合成会话摘要',{exact:false}).first().waitFor();
    assert.equal(await p.locator('.as-source').count(),1);
    assert.deepEqual(requests,['anthropic','responses','summary']);
    if(voice){
      await nav('聊天记录');
      await p.locator('.lb-session-list button').filter({hasText:'交付计划群'}).click();
      await click(p,'会话内搜索');
      await p.getByLabel('检索正文').fill('周报和样稿');
      await p.locator('.lb-transcript mark').filter({hasText:'周报和样稿'}).waitFor();
      await click(p,'总结会话');
      await p.getByText('没有找到可用的聊天文字').waitFor();
      await p.getByText(/本机保存的附件转写不参与总结/).waitFor();
      assert.equal(await p.getByLabel('只看含关键词的原话').inputValue(),'周报和样稿');
      assert(await p.getByRole('button',{name:'总结聊天',exact:true}).isDisabled());
      assert.equal(await p.getByRole('alertdialog').count(),0);
      assert.deepEqual(requests,['anthropic','responses','summary']);
      console.log('PASS native local transcript search never expands AI summary or sends an extra request');
      await nav('图片与视频');
      await click(p,'本机媒体档案');
      await click(p,'语音转文字');
      const modal=p.getByRole('dialog',{name:'语音转文字'});
      const draft=modal.getByLabel('核对第 1 段文字');
      const player=modal.locator('.arc-player');
      await click(player,'静音');
      await click(player,'播放速度 1 倍');
      await click(player,'播放语音');
      await p.waitForFunction(()=>{
        const el=document.querySelector('.arc-player audio');
        return el?.muted && el.playbackRate===1.25 && el.currentTime>0;
      });
      await click(player,'暂停语音');
      const seek=player.getByLabel('播放进度');
      await seek.press('Home');
      assert.equal(await player.locator('audio').evaluate(el=>el.currentTime),0);
      assert.equal(await seek.inputValue(),'0');
      await seek.press('ArrowRight');
      await p.waitForFunction(()=>{
        const el=document.querySelector('.arc-player audio');
        return el?.paused && Math.abs(el.currentTime-0.1)<0.01;
      });
      await click(player,'取消静音');
      await player.getByLabel('音量').press('ArrowLeft');
      assert.equal(await player.locator('audio').evaluate(el=>el.volume),0.95);
      await player.locator('audio').evaluate(el=>{
        el.addEventListener('volumechange',e=>e.stopImmediatePropagation(),{capture:true,once:true});
      });
      await click(player,'静音');
      assert.equal(await player.getByLabel('音量').inputValue(),'0');
      await click(player,'取消静音');
      assert.equal(await player.getByLabel('音量').inputValue(),'0.95');
      await player.getByLabel('音量').press('ArrowLeft');
      assert.equal(await player.locator('audio').evaluate(el=>el.volume),0.9);
      await click(modal,'中转转写');
      await modal.getByText(base+'/audio/transcriptions',{exact:true}).waitFor();
      assert.equal(await modal.getByLabel('转写模型').inputValue(),'whisper-1');
      await modal.getByLabel('转写模型').fill('invalid model');
      assert(await modal.getByRole('button',{name:'确认发送语音'}).isDisabled());
      await modal.getByLabel('转写模型').fill('whisper-1');
      if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:require('node:path').join(process.env.WEPULSE_SCREEN_DIR,'voice-confirm.png')});
      await click(modal,'取消');
      assert.equal(await draft.inputValue(),'');
      await click(modal,'中转转写');
      await modal.locator('.arc-relay input:focus').waitFor();
      await p.keyboard.press('Escape');
      await modal.locator('.arc-voice-actions .primary:focus').waitFor();
      assert.deepEqual(requests,['anthropic','responses','summary']);
      await click(modal,'中转转写');
      await modal.getByLabel('转写模型').fill('unsupported');
      await click(modal,'确认发送语音');
      await modal.getByText(/中转站未接受语音/).waitFor();
      assert.deepEqual(requests,['anthropic','responses','summary','unsupported']);
      await p.keyboard.press('Escape');
      await modal.waitFor({state:'hidden'});
      await click(p,'批量转写 2 段');
      const first=modal.getByLabel('转写第 1 段',{exact:true});
      const second=modal.getByLabel('转写第 2 段',{exact:true});
      await first.uncheck();await second.uncheck();
      assert(await modal.getByRole('button',{name:'中转转写'}).isDisabled());
      assert(await modal.getByRole('button',{name:'本机转写'}).isDisabled());
      await first.check();
      await click(modal,'中转转写');
      await modal.getByText('仅发送第 1 段',{exact:true}).waitFor();
      assert.equal(await modal.evaluate(d=>d.scrollTop),0);
      assert(await second.isDisabled());
      assert.deepEqual(requests,['anthropic','responses','summary','unsupported']);
      if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:require('node:path').join(process.env.WEPULSE_SCREEN_DIR,'voice-batch.png')});
      assert.equal(await modal.getByLabel('转写模型').inputValue(),'whisper-1');
      await modal.getByLabel('转写模型').fill('custom-transcription');
      await click(modal,'确认发送语音');
      await p.waitForFunction(()=>document.querySelector('.arc-voice textarea')?.value==='请核对明天下午的会议时间');
      assert.equal(await modal.getByLabel('核对第 2 段文字').inputValue(),'');
      assert(!await second.isChecked());
      console.log('PASS native relay sends only selected audio and leaves unchecked draft empty');
      assert.deepEqual(requests,['anthropic','responses','summary','unsupported','voice']);
      await draft.fill('明天下午三点核对资料');
      await p.keyboard.press('Control+k');
      assert.equal(await draft.inputValue(),'明天下午三点核对资料');
      await p.keyboard.press('Escape');
      const leave=p.getByRole('dialog',{name:'退出语音校对？'});
      await click(leave,'继续校对');
      await leave.waitFor({state:'hidden'});
      assert.equal(await draft.inputValue(),'明天下午三点核对资料');
      await draft.fill('');
      await p.keyboard.press('Escape');
      await modal.waitFor({state:'hidden'});
      await click(p,'语音转文字');
      await click(modal,'中转转写');
      assert.equal(await modal.getByLabel('转写模型').inputValue(),'custom-transcription');
      await click(modal,'取消');
      await draft.fill('明天下午三点核对资料');
      console.log('PASS native relay remembers only a successful model after reopening, without resending');
      assert.deepEqual(requests,['anthropic','responses','summary','unsupported','voice']);
      await click(modal,'保存转写');
      await modal.getByText('已保存',{exact:true}).waitFor();
      await p.keyboard.press('Escape');
      await p.getByText('明天下午三点核对资料',{exact:true}).waitFor();
      console.log('PASS native voice relay, cancel, unsupported endpoint, exact WAV, custom model, review and save');
      await nav('AI 助手');
      await p.getByText('想从聊天里找什么？').waitFor();
    }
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
