// Edge 合成头像计划。仅替代本次 IPC，不向真实微信发请求。
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
async function run(){
  const {createServer}=await import('vite');
  const server=await createServer({mode:'mock',server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
    name:'avatar-fixture',enforce:'pre',
    resolveId(id,source){
      if(id==='../ipc/client'&&source?.endsWith('/library/ConversationAvatars.tsx'))return '\0avatar-fixture';
    },
    load(id){
      if(id!=='\0avatar-fixture')return;
      return `export const USE_MOCK=true;
        export async function invokeCmd(cmd,{request:r}){
          if(cmd!=='library_avatars')throw Error(cmd);
          window.log.push(r);
          if(r.action==='check')return {missing:4,count:3,ticket:'plan-'+window.log.length,host:'wx.qlogo.cn'};
          if(r.action==='cancel')return null;
          if(r.action==='download'&&r.consent){
            if(window.hold)await new Promise(resolve=>window.release=resolve);
            return {saved:true};
          }
          throw Error('unexpected request');
        }`;
    }
  }]});
  let browser;
  try{
    await server.listen();
    browser=await chromium.launch({channel:'msedge',headless:true});
    const p=await browser.newPage({baseURL:server.resolvedUrls.local[0],viewport:{width:760,height:520}});
    const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    p.on('request',req=>{if(/^https?:/.test(req.url())&&!req.url().startsWith(server.resolvedUrls.local[0]))errors.push('unexpected network');});
    await p.addInitScript(()=>{window.log=[];window.hold=true;});
    p.setDefaultTimeout(18000);
    await p.goto('/?win=library&mock=panel');
    const click=name=>p.getByRole('button',{name,exact:true}).first().click();
    const log=()=>p.evaluate(()=>window.log.map(r=>r.action));
    await click('会话详情');await click('会话头像');
    assert.deepEqual(await log(),[]);
    await click('检查头像来源');
    await p.getByText(/只向 wx.qlogo.cn/).waitFor();
    await p.getByText(/还有 1 张/).waitFor();
    const dlg=p.getByRole('dialog',{name:'会话详情'});
    assert(await dlg.evaluate(el=>el.scrollWidth<=el.clientWidth&&el.getBoundingClientRect().bottom<=innerHeight));
    if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'avatars-preview.png')});
    assert.deepEqual(await log(),['check']);
    await click('取消');
    assert.deepEqual(await log(),['check','cancel']);
    await click('重新检查');await click('确认下载 3 张');
    await p.getByRole('progressbar',{name:'头像下载进度'}).waitFor();
    await click('停止下载');
    await p.evaluate(()=>{window.release();window.hold=false;});
    await p.getByText(/已停止/).waitFor();
    assert.deepEqual(await log(),['check','cancel','check','download','cancel']);
    await click('重新检查');await click('确认下载 3 张');
    await p.getByText(/已保存 3 张/).waitFor();
    assert.deepEqual((await log()).slice(5),['check','download','download','download']);
    await click('重新检查');
    await p.getByText(/只向 wx.qlogo.cn/).waitFor();
    await p.keyboard.press('Escape');
    await dlg.waitFor({state:'hidden'});
    assert.deepEqual((await log()).slice(-2),['check','cancel']);
    assert.deepEqual(errors,[]);
    console.log('PASS avatar confirmation, count, cancel, in-flight stop, success, close and 760 × 520 viewport');
  }finally{
    await browser?.close();
    await server.close();
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
