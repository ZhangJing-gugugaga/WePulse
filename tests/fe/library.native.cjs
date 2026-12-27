// Windows 调试版，独立数据库与 WebView2 资料。需要本机 Edge WebView2、Python 和 Playwright。
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const net=require('node:net');
const {spawn,execFileSync}=require('node:child_process');
const {once}=require('node:events');
const {chromium}=require('playwright');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const binary=path.resolve('src-tauri/target/x86_64-pc-windows-msvc/debug/wepulse.exe');
const click=(p,name)=>p.getByRole('button',{name,exact:true}).first().click();
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'wepulse-native-'));
const db=path.join(profile,'wepulse.db');
const python=source=>execFileSync('python',['-B','-X','utf8','-c',source,db],{encoding:'utf8',windowsHide:true});
async function main(){
  assert(process.platform==='win32'&&fs.existsSync(binary));
  const check=()=>execFileSync('powershell.exe',['-NoProfile','-Command','if(Get-Process -Name wepulse -ErrorAction SilentlyContinue){exit 9}'],{windowsHide:true});
  check();
  const {createServer}=await import('vite');
  const server=await createServer({mode:'development',server:{host:'127.0.0.1',port:5173,strictPort:true,hmr:false}});
  const errors=[];
  let app,browser;
  async function stop(){
    if(browser)await browser.close().catch(()=>{});browser=undefined;
    if(app&&app.exitCode===null&&app.signalCode===null){const ended=once(app,'exit');app.kill();await ended;}
    app=undefined;
  }
  async function start(){
    check();
    const loop=net.createServer();
    loop.listen(0,'127.0.0.1');await once(loop,'listening');
    const port=loop.address().port;
    await new Promise(r=>loop.close(r));
    const env={...process.env,APPDATA:path.join(profile,'roaming'),LOCALAPPDATA:path.join(profile,'local'),
      WEPULSE_DATA_DIR:profile,WEBVIEW2_USER_DATA_FOLDER:path.join(profile,'wv'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-address=127.0.0.1 --remote-debugging-port='+port};
    delete env.WEPULSE_API_KEY;delete env.WEPULSE_PLAYBACK;
    app=spawn(binary,[],{windowsHide:true,env,stdio:'ignore'});
    for(let i=0;i<150;i++){
      assert.equal(app.exitCode,null,'调试版提前退出');
      if(fs.existsSync(db)){
        try{browser=await chromium.connectOverCDP('http://127.0.0.1:'+port,{timeout:1200});break;}catch{}
      }
      await sleep(200);
    }
    assert(browser&&fs.existsSync(db),'调试环境没有启动');
    const ctx=browser.contexts()[0];
    ctx.setDefaultTimeout(15000);
    const attach=p=>p.on('pageerror',e=>errors.push(e.name));
    ctx.pages().forEach(attach);
    ctx.on('page',attach);
    const win=async name=>{
      for(let i=0;i<150;i++){
        const page=ctx.pages().find(p=>p.url().includes('win='+name));
        if(page){await page.waitForLoadState('domcontentloaded');return page;}
        await sleep(150);
      }
      throw new Error('未找到窗口 '+name);
    };
    return {win,ctx};
  }
  try{
    await server.listen();
    const fresh=await start();
    const settings=await fresh.win('settings');
    await settings.getByRole('button',{name:'先手动记待办'}).waitFor();
    await click(settings,'先手动记待办');
    const desktop=await fresh.win('panel');
    await sleep(1200);
    const manual='整理会议议程';
    await click(desktop,'新增待办');
    await desktop.locator('.wp-quickadd-input').fill(manual);
    await click(desktop,'保存待办');
    await desktop.getByText(manual,{exact:true}).first().waitFor();
    await click(desktop,'更多工具与视图');
    await click(desktop,'微信与待办');
    const library=await fresh.win('library');
    await library.getByText('选择微信会话',{exact:true}).waitFor();
    await click(library,'待办清单');
    await library.locator('.lb-task').filter({hasText:manual}).waitFor();
    console.log('PASS native fresh profile → manual → library task');
    await stop();
    python(`import sqlite3,sys,datetime
d=sqlite3.connect(sys.argv[1])
today=datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
time=lambda i:(today+datetime.timedelta(seconds=i)).isoformat().replace('+00:00','Z')
for a in ['sample-a','sample-b']:
 d.execute("INSERT INTO account(id,display_name,detected_at) VALUES(?,?,?)",(a,'示例',time(-5)))
 for g,name in [('trial@chatroom','交付计划群'),('trial-peer','项目设计'),('other','未授权会话')]:
  d.execute("INSERT INTO chat_group(id,account_id,name,selected,first_seen_at,updated_at) VALUES(?,?,?,?,?,?)",(g,a,name,int(g!='other'),time(-7),time(-7)))
for k,v in [('account.current','sample-a'),('onboard.done','1'),('onboard.localList','0'),('privacy.wxRiskAccepted','1'),('privacy.modelNoticeAccepted','0'),('read.mode','manual')]:
 d.execute("INSERT OR REPLACE INTO setting(key,value,updated_at) VALUES (?,?,?)",(k,v,time(-4)))
sql="INSERT INTO msg(account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,sender_id,sender_name,type_code,text,inserted_at) VALUES(?,?,'builtin',?,?,?,?,?,1,?,?)"
d.executemany(sql,(('sample-a','trial@chatroom','candidate-'+str(i),time(i-12000),time(i-12000),'sample-a' if i%2 else 'peer','我' if i%2 else '项目组','演示归档 '+str(i),time(-2)) for i in range(12000)))
for a,g,key,content in [('sample-a','trial@chatroom','work','下周请核对合同日期'),('sample-a','trial-peer','design','下周二交付设计图'),('sample-b','trial@chatroom','work','仅第二个账号可见'),('sample-a','other','secret','未选中的测试原话')]:
 d.execute(sql,(a,g,key,time(0),time(0),'peer','项目组',content,time(0)))
d.commit()`);
    const second=await start();
    const desk=await second.win('panel');
    const openLibrary=async(panel,win)=>{
      await click(panel,'更多工具与视图');
      await click(panel,'微信与待办');
      return win('library');
    };
    // 通过灵动岛展开清单。
    const island=await second.win('island');
    const capsule=island.locator('.wp-capsule-text');
    if(!(await capsule.isVisible()))await island.locator('[aria-label*="悬停展开"]').hover({timeout:3000}).catch(()=>{});
    await capsule.click({timeout:5000});
    const p=await openLibrary(desk,second.win);
    const nav=name=>p.locator('.lb-rail').getByRole('button',{name,exact:true}).click();
    await nav('全局搜索');
    const input=p.getByLabel('检索正文');
    const t=Date.now();
    await input.fill('核对合同');
    const hit=p.locator('.lb-message').filter({hasText:'核对合同日期'});
    await hit.locator('mark').waitFor();
    const elapsed=Date.now()-t;
    await hit.getByRole('button',{name:'收藏原话'}).click();
    await hit.getByRole('button',{name:'取消收藏'}).waitFor();
    await hit.getByRole('button',{name:'定位原话'}).click();
    const target=p.locator('.lb-message[data-focused=true]');
    await target.hover();
    await target.getByRole('button',{name:'转为待办'}).click();
    const modal=p.getByRole('dialog');
    await modal.getByLabel('待办标题').fill('核对合同日期');
    await click(p,'加入待办');
    await modal.getByText('核对合同日期',{exact:true}).waitFor();
    await p.keyboard.press('Escape');
    await nav('待办清单');
    await p.locator('.lb-task').filter({hasText:'核对合同日期'}).waitFor();
    await p.locator('.lb-task').filter({hasText:manual}).waitFor();
    await nav('聊天分析');await p.locator('.an-page').waitFor();
    await nav('导出中心');await p.locator('.ex-page').waitFor();
    await nav('账号与消息通知');
    await p.locator('.lb-account:not(:disabled)').click();
    await p.getByText('仅第二个账号可见',{exact:true}).first().waitFor();
    await nav('收藏');
    await p.getByText('还没有收藏').waitFor();
    await nav('账号与消息通知');
    await p.locator('.lb-account:not(:disabled)').click();
    await nav('收藏');
    await hit.waitFor();
    console.log('PASS native 12000-message query '+elapsed+'ms (including debounce), create, profile isolation and star');
    await nav('账号与消息通知');
    await click(p,'接口与集成');
    const api=net.createServer();
    api.listen(0,'127.0.0.1');await once(api,'listening');
    const localPort=api.address().port;
    await new Promise(r=>api.close(r));
    await p.getByLabel('本机端口').fill(String(localPort));
    await click(p,'启动本机服务');
    await p.getByText('正在本机运行',{exact:true}).waitFor();
    const origin='http://127.0.0.1:'+localPort;
    assert.equal((await fetch(origin+'/health')).status,200);
    assert.equal((await fetch(origin+'/api/v1/sessions')).status,401);
    await click(p,'停止服务');
    await p.getByText('本机服务已关闭',{exact:true}).waitFor();
    await sleep(250);
    await assert.rejects(fetch(origin+'/health'));
    console.log('PASS native start, unauthenticated read denied, stop closes port');
    await nav('应用锁');
    const password=require('node:crypto').randomUUID();
    await p.getByLabel('设置应用密码').fill(password);
    await p.getByLabel('再次输入密码').fill(password);
    await click(p,'启用应用锁');
    await p.getByRole('button',{name:'立即锁定'}).waitFor({timeout:90000});
    await click(p,'立即锁定');
    await p.getByText('WePulse 已锁定').waitFor();
    const blocked=page=>page.evaluate(async()=>{
      const commands=['cfg_get','library_page','todo_list','library_catalog','library_export','library_preferences'];
      return Promise.all(commands.map(async cmd=>{
        try{await window.__TAURI_INTERNALS__.invoke(cmd,cmd==='library_page'?{query:{}}:cmd==='library_export'?{request:{action:'status'}}:{});return false;}
        catch(e){return e.userMessage==='请先解锁 WePulse';}
      }));
    });
    assert((await blocked(p)).every(Boolean));
    await stop();
    const third=await start();
    const lock=await third.win('library');
    await lock.getByText('WePulse 已锁定').waitFor();
    assert((await blocked(lock)).every(Boolean));
    await lock.getByLabel('应用密码').fill(password);
    await click(lock,'解锁');
    await lock.locator('.lb-rail').waitFor({timeout:90000});
    await lock.locator('.lb-rail').getByRole('button',{name:'收藏',exact:true}).click();
    await lock.locator('.lb-message').filter({hasText:'核对合同日期'}).waitFor();
    console.log('PASS native app lock, IPC guard, restart, unlock and persistence');
    assert.deepEqual(errors,[]);
  }finally{
    await stop();await server.close();
    // WebView2 会在宿主退出后继续刷新用户配置，等浏览器释放目录句柄。
    await sleep(3000);
    const resolved=fs.realpathSync.native(profile);
    if(path.dirname(resolved).toLowerCase()===fs.realpathSync.native(os.tmpdir()).toLowerCase()&&/^wepulse-native-[a-zA-Z0-9]{6}$/.test(path.basename(resolved))){
      fs.rmSync(resolved,{recursive:true,force:false,maxRetries:12,retryDelay:180});
    }
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
