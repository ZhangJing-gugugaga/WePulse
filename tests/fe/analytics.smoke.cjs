// Edge + Vite，挂载真实分析组件。只替换 IPC 数据源，所有记录均为合成样本。
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const fixtures = {
  groups: [
    {id:'a', name:'小南',kind:'private'}, {id:'b', name:'小北',kind:'private'}, {id:'c', name:'小西',kind:'private'},
    {id:'g',name:'设计组',kind:'group'}, {id:'x',name:'已暂停',kind:'private',paused:true},
  ].map(g=>({myAliases:['阿远'],policy:'all',selected:true,paused:false,...g})),
  messages: [
    ['a','小南',0,'核对周报'],['b','阿远',1,'开会吗'],['c','小西',2,'请确认'],
    ['a','阿远',3,'收到'],['a','小南',10,'还有一项'],['g','小周',12,'@阿远 明天见'],
    ['g','小李',15,'@所有人 周会'],['x','忽略',17,'不应展示'],
  ].map(([groupId,senderName,minute,text],index)=>({
    id:index+1,groupId,senderName,text,sentAtLocal:new Date(new Date().setHours(10,minute,0,0)).toISOString(),
  })).reverse(),
};
const click = (p,name)=>p.getByRole('button',{name,exact:true}).click();
async function run() {
  const { createServer } = await import('vite');
  const server = await createServer({
    mode:'mock', server:{host:'127.0.0.1',port:0,hmr:false},optimizeDeps:{include:['react','react-dom/client','lucide-react']},
    plugins:[{
      name:'fixture-analytics',enforce:'pre',
      resolveId(id,source) {
        if(id==='../ipc/client'&&source?.toLowerCase().includes('/library/analytics'))return '\0fixture';
      },
      load(id) {
        if(id!=='\0fixture')return;
        return `
          export async function invokeCmd(cmd,args){
            const {groups,messages}=window.fixture;
            if(cmd==='cfg_get')return {groups};
            if(cmd==='msg_search')return {items:args.replyDirection
              ?messages.filter(m=>m.id===(args.replyDirection==='mine'?3:2)):messages};
            const demo=await import('/src/library/analyticsDemo.ts');
            if(cmd==='analytics_report')return demo.analyticsDemo(args.query);
            if(cmd==='analytics_save')return demo.saveDemo(args.file);
            throw Error(cmd);
          }`;
      },
    }],
  });
  let browser;
  try {
    await server.listen();
    const baseURL=server.resolvedUrls.local[0];
    browser=await chromium.launch({channel:'msedge',headless:true});
    const p=await browser.newPage({baseURL,viewport:{width:1020,height:760},acceptDownloads:true});
    const errors=[];
    p.on('pageerror',e=>{errors.push(e.message);console.error(e.message);});
    p.setDefaultTimeout(18000);
    await p.addInitScript(data=>{window.fixture=data;},fixtures);
    const css=fs.existsSync('src/library/library.css')?'<link rel="stylesheet" href="/src/library/library.css">':'';
    const html=await server.transformIndexHtml('/analytics-check',`<!DOCTYPE html><html><head>${css}
      <style>body{margin:0;font-family:"Microsoft YaHei UI",sans-serif}
      .library-root{height:100vh;width:100%;display:flex;--lib-muted:#63706f;--lib-ink:#193031;--lib-soft:#f3f6f7;--lib-surface:white;--lib-accent:#177769}
      .lib-page{overflow:auto;flex:1;box-sizing:border-box;padding:28px}</style></head><body><main class="library-root"></main>
      <script type="module">
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {Analytics} from '/src/library/Analytics.tsx';
        const root=createRoot(document.querySelector('.library-root'));
        window.mount=(report=false,initialGroup,revision=0)=>root.render(React.createElement(Analytics,{
          groups:window.fixture.groups,onMessage:id=>window.opened=id,notify:msg=>window.notice=msg,report,initialGroup,revision
        }));
        window.mount();
      </script></body></html>`);
    await p.route('**/analytics-check',route=>route.fulfill({contentType:'text/html',body:html}));
    await p.goto('/analytics-check');
    await p.getByText('只收到 1',{exact:true}).waitFor();
    assert.equal(await p.locator('.an-person').count(),4);
    assert.equal(await p.getByText('不应展示',{exact:false}).count(),0);
    await click(p,'只发出 1');
    assert.equal(await p.locator('.an-person').count(),1);
    await click(p,'只收到的段');
    assert.equal(await p.locator('.an-event').count(),2);
    await p.locator('.an-event').first().click();
    assert.equal(await p.evaluate(()=>window.opened),5);
    await click(p,'只发出的段');
    assert.equal(await p.locator('.an-event').count(),1);
    await click(p,'@我');
    const download=async(name)=>{
      const completed=p.waitForEvent('download');
      await click(p,name);
      const file=await completed;
      return fs.readFileSync(await file.path());
    };
    const csv=(await download('明细 CSV')).toString('utf8');
    assert(csv.includes('明天见') && !csv.includes('周会'));
    await click(p,'等我回复');
    const replies=p.getByRole('region',{name:'回复候选'});
    await replies.getByText('请确认',{exact:true}).click();
    assert.equal(await p.evaluate(()=>window.opened),3);
    await p.getByLabel('搜索回复候选').fill('无匹配');
    await replies.getByText(/没有匹配的候选/).waitFor();
    assert(await replies.getByText('导出 CSV').isDisabled());
    await click(p,'等对方回复');
    await replies.getByText('开会吗',{exact:true}).waitFor();
    const pending=JSON.parse((await download('导出 JSON')).toString('utf8'));
    assert.equal(pending.direction,'followUp');
    assert.deepEqual(pending.items.map(row=>row.id),[2]);
    await p.setViewportSize({width:430,height:580});
    assert(await replies.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await p.setViewportSize({width:1020,height:760});
    await click(p,'概览');
    await click(p,'排除会话');
    await p.getByLabel('小南').check();
    await click(p,'应用排除');
    await p.getByText('已排除 1').waitFor();
    const json=JSON.parse((await download('完整 JSON')).toString('utf8'));
    assert.equal(json.excludedCount,1);
    assert(!JSON.stringify(json).includes('小南'));
    assert(!('signature' in json));
    await p.evaluate(()=>window.mount(true));
    await p.getByRole('heading',{name:'每月聊得最多的朋友'}).waitFor();
    const monthly=p.locator('.an-month-list button').first();
    assert.match(await monthly.innerText(),/小南/);
    await monthly.click();
    assert.equal(await p.evaluate(()=>window.opened),1);
    const yearly=JSON.parse((await download('完整 JSON')).toString('utf8'));
    assert.equal(yearly.people.length,3);
    assert.equal(yearly.annual.months[0].messages,3);
    assert((await download('汇总 CSV')).toString('utf8').includes('私聊联系人'));
    await p.getByLabel('包含群聊').check();
    await p.locator('.an-person').filter({hasText:'设计组'}).waitFor();
    assert.match(await monthly.innerText(),/小南/);
    await p.getByLabel('选择会话').selectOption('g');
    await p.locator('.an-person').filter({hasText:'设计组'}).waitFor();
    assert.equal(await p.getByLabel('包含群聊').count(),0);
    assert.equal(await p.locator('.an-month-list').count(),0);
    await p.evaluate(()=>window.mount(false));
    await p.getByRole('heading',{name:'聊天分析'}).waitFor();
    await p.evaluate(()=>{
      const f=window.fixture;
      f.groups[0].name='小南 · 很长的联系人备注'.repeat(4);
      f.messages=Array.from({length:12},(_,i)=>({...f.messages.at(-1),id:12-i,
        sentAtLocal:new Date(new Date().getFullYear(),11-i,15,12).toISOString()}));
      window.mount(true,undefined,1);
    });
    await p.locator('.an-month-list button').nth(11).waitFor();
    for(const width of [1020,490]){
      await p.setViewportSize({width,height:700});
      assert(await p.locator('.an-month-list').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      assert.deepEqual(await p.locator('.an-month-list time').allTextContents(),Array.from({length:12},(_,i)=>(i+1)+' 月'));
    }
    await p.evaluate(()=>{
      window.fixture.groups.forEach(g=>g.paused=g.kind!=='group');
      window.mount(true,undefined,2);
    });
    await p.getByText(/勾选「包含群聊」可查看群聊年报/).waitFor();
    await p.evaluate(f=>{window.fixture=f;},fixtures);
    await p.evaluate(()=>window.mount(true,'a'));
    await p.getByRole('heading',{name:'每月聊天'}).waitFor();
    await p.locator('canvas').waitFor();
    const png=await download('保存图片');
    assert.equal(png.subarray(1,4).toString(),'PNG');
    assert.equal(png.readUInt32BE(16),900);
    assert.equal(png.readUInt32BE(20),1230);
    await click(p,'夜航');
    assert.notDeepEqual(await download('保存图片'),png);
    await p.getByLabel('显示对方名称').check();
    for(const width of [1020,630,490]){
      await p.setViewportSize({width,height:700});
      assert(await p.locator('.an-page').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    }
    await p.setViewportSize({width:1020,height:760});
    await p.screenshot({path:path.join(os.tmpdir(),'wepulse-analytics-proof.png')});
    await click(p,'保存静音视频');
    await click(p,'取消生成');
    await p.getByText('已取消生成').first().waitFor();
    const video=await download('保存静音视频');
    assert.equal(video.subarray(0,4).toString('hex'),'1a45dfa3');
    const file=path.join(os.tmpdir(),'wepulse-analytics-proof.webm');
    fs.writeFileSync(file,video);
    await p.evaluate(()=>{window.fixture.groups[0].paused=true;window.mount(true,'a',1);});
    await p.getByText(/这个会话已不在可分析的范围/).waitFor();
    assert.equal(await p.locator('canvas').count(),0);
    assert.deepEqual(errors,[]);
    console.log('单向联系人/会话段、点名筛选、原话跳转、排除与 CSV/JSON、双人海报、视频取消/保存、撤销权限通过',file);
  } finally {await browser?.close(); await server.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
