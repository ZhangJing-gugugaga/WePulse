// Edge 合成数据，只替换通知领取结果。系统横幅点击由 notification.native.cjs 单独验证。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');

async function run(){
  const {createServer}=await import('vite');
  const server=await createServer({mode:'mock',server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
    name:'notice-fixture',enforce:'pre',
    resolveId(id,source){
      if(id==='../ipc/client'&&source?.endsWith('/library/Library.tsx'))return '\0notice-fixture';
    },
    load(id){
      if(id!=='\0notice-fixture')return;
      return `
        import {invokeCmd as base} from '/src/ipc/client.ts';
        export {USE_MOCK} from '/src/ipc/client.ts';
        export async function invokeCmd(cmd,args){
          if(cmd!=='library_notice')return base(cmd,args);
          const keyword=window.pending;
          window.pending='';
          if(!keyword)return null;
          const page=await base('library_page',{query:{keyword}});
          return page.items[0].id;
        }`;
    }
  }]});
  let browser;
  try{
    await server.listen();
    browser=await chromium.launch({channel:'msedge',headless:true});
    const p=await browser.newPage({baseURL:server.resolvedUrls.local[0],viewport:{width:760,height:520}});
    p.setDefaultTimeout(12000);
    const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    const first='联调排期可以定了吗', second='明天可以演示吗';
    const focus=text=>p.locator('.lb-message[data-focused=true]').filter({hasText:text}).waitFor();
    const click=name=>p.getByRole('button',{name,exact:true}).first().click();
    const signal=text=>p.evaluate(text=>{
      window.pending=text;
      const bus=new BroadcastChannel('wepulse-mock-bus');
      bus.postMessage({name:'wp://message-notice',payload:null});bus.close();
    },text);
    await p.addInitScript(text=>{window.pending=text;},first);
    await p.goto('/?win=library&mock=panel');
    await focus(first);
    await click('待办清单');
    await signal(second);
    await focus(second);
    await click('账号与消息通知');
    const check=p.getByLabel('接收新消息通知');
    await check.check();
    await signal(first);
    await p.getByRole('button',{name:'查看通知原话'}).waitFor();
    assert(await check.isChecked());
    await click('忽略');
    assert(await check.isChecked());
    await signal(first);
    await click('查看通知原话');
    await focus(first);
    await click('隐私模式');
    await signal(second);
    await p.waitForFunction(()=>window.pending==='');
    assert.equal(await p.locator('.lb-message').count(),0);
    await click('恢复显示');
    await focus(second);
    assert.deepEqual(errors,[]);
    console.log('PASS Edge notification destination on first open, active window, unsaved preferences and privacy mode');
  }finally{
    await browser?.close();
    await server.close();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
