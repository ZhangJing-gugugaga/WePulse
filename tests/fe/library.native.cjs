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
  // 只对本次调试进程、指定标题的 Windows 系统选择框发送消息，不用全局键盘或剪贴板。
  function pick(title,target){
    execFileSync('python',['-B','-X','utf8','-c',`import sys,time,ctypes as c
from ctypes import wintypes as w
user=c.windll.user32
pid,caption,value=int(sys.argv[1]),sys.argv[2],sys.argv[3]
def collect(parent):
 result=[]
 @c.WINFUNCTYPE(w.BOOL,w.HWND,w.LPARAM)
 def visit(h,_):
  owner=w.DWORD()
  user.GetWindowThreadProcessId(h,c.byref(owner))
  if owner.value!=pid or not user.IsWindowVisible(h):return True
  name=c.create_unicode_buffer(512)
  user.GetClassNameW(h,name,512)
  title=c.create_unicode_buffer(1024)
  user.GetWindowTextW(h,title,1024)
  result.append((h,name.value,title.value,user.GetDlgCtrlID(h),user.GetDlgCtrlID(user.GetParent(h))))
  return True
 if parent:user.EnumChildWindows(parent,visit,0)
 else:user.EnumWindows(visit,0)
 return result
for attempt in range(130):
 windows=[h for h,k,t,_,_ in collect(None) if k=='#32770' and t==caption]
 if len(windows)==1:
  items=collect(windows[0])
  edits=[h for h,k,t,i,p in items if k=='Edit' and (i in (1148,1152) or p==1148 or (caption=='保存分析结果' and i==1001))]
  buttons=[h for h,k,t,i,p in items if k=='Button' and i==1]
  if len(edits)==1 and len(buttons)==1:
   edit,button=edits[0],buttons[0]
   if not user.IsWindowEnabled(edit):continue
   assert user.SendMessageW(edit,12,0,c.c_wchar_p(value))
   # Windows 可能在加载上次的目录后重置文件名。只提交确认仍是本次目标的对话框。
   time.sleep(.3)
   current=c.create_unicode_buffer(len(value)+8)
   user.SendMessageW(edit,13,len(current),current)
   if current.value!=value or not user.IsWindowEnabled(button):continue
   assert user.PostMessageW(button,245,0,0)
   for _ in range(80):
    if not user.IsWindow(windows[0]):break
    time.sleep(.1)
   else:raise RuntimeError(f'提交后系统选择框仍打开 {caption}')
   break
 time.sleep(.1)
else:
 dialogs=[h for h,k,t,_,_ in collect(None) if k=='#32770']
 controls=[(k,i,p) for h in dialogs for _,k,_,i,p in collect(h) if k in ('Button','Edit')]
 raise RuntimeError(f'未匹配到本次进程的系统选择框 {caption}，同标题 {len(windows)}，对话框 {len(dialogs)}，控件 {controls}')`,String(app.pid),title,target],{windowsHide:true,timeout:45000});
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
    const attach=p=>{
      p.on('pageerror',e=>errors.push(e.name));
      p.on('console',m=>{
        if(m.text().includes('state not managed'))errors.push('startup IPC before state');
        if(m.text().includes("Couldn't find callback id"))errors.push('lost window callback');
      });
    };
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
    const livePhoto=process.env.WEPULSE_TEST_LIVE==='1';
    if(livePhoto)execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=160x120:rate=12',
      '-t','1.5','-c:v','libx264','-threads','1','-pix_fmt','yuv420p','-an',path.join(profile,'live.mp4')],{windowsHide:true,timeout:90000});
    await server.listen();
    const fresh=await start();
    const winStatus=(page,command)=>page.evaluate(command=>window.__TAURI_INTERNALS__.invoke('plugin:window|'+command),command);
    // 等待宿主状态和标题栏一致，避免在 Windows 窗口动画中途发出下一次点击。
    async function expectWindow(page,command,expected){
      const deadline=Date.now()+5000;
      const label=expected?'还原窗口':'最大化';
      do{
        if(await winStatus(page,command)===expected &&
          (command!=='is_maximized'||await page.locator('.wp-windowbar').getByRole('button',{name:label}).isVisible())){
          await sleep(100);
          if(await winStatus(page,command)===expected)break;
        }
        await sleep(80);
      }while(Date.now()<deadline);
      assert.equal(await winStatus(page,command),expected,command);
      if(command==='is_maximized')assert(await page.locator('.wp-windowbar').getByRole('button',{name:label}).isVisible(),label);
    }
    const verifyFrame=async page=>{
      const bar=page.locator('.wp-windowbar');
      await bar.waitFor();
      assert.equal(await winStatus(page,'is_decorated'),false);
      assert.equal(await bar.evaluate(node=>{
        const hit=el=>{
          const r=el.getBoundingClientRect();
          return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        };
        return node.hasAttribute('data-tauri-drag-region') && hit(node)===node &&
          hit(node.querySelector('.wp-wordmark'))===node &&
          [...node.querySelectorAll('button')].every(b=>hit(b)===b&&!b.hasAttribute('data-tauri-drag-region'));
      }),true);
      if(await winStatus(page,'is_maximized'))await click(bar,'还原窗口');
      await expectWindow(page,'is_maximized',false);
      await click(bar,'最大化');
      await expectWindow(page,'is_maximized',true);
      await click(bar,'还原窗口');
      await expectWindow(page,'is_maximized',false);
      // 向标题栏发送双击的第二次按下，由 Tauri 的拖动区处理，避免操控系统鼠标。
      for(const maximized of [true,false]){
        await bar.dispatchEvent('mousedown',{button:0,detail:2});
        await expectWindow(page,'is_maximized',maximized);
      }
    };
    const settings=await fresh.win('settings');
    await settings.getByRole('button',{name:'先手动记待办'}).waitFor();
    await verifyFrame(settings);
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
    assert.equal(await library.evaluate(()=>window.__TAURI_INTERNALS__.invoke('library_notice')),null);
    await desktop.evaluate(async()=>{
      const invoke=window.__TAURI_INTERNALS__.invoke;
      const denied=await invoke('library_notice').then(()=>false,()=>true);
      if(!denied)throw new Error('桌面清单不应领取主窗口消息通知');
      await invoke('island_show_panel',{todoId:document.querySelector('.wp-row[data-todo-id]').dataset.todoId});
    });
    await desktop.locator('.wp-detail-title').filter({hasText:manual}).waitFor();
    await desktop.keyboard.press('Escape');
    await desktop.locator('.wp-row[data-todo-id]').first().waitFor();
    console.log('PASS native notification destination command opens the matching task, message receiver restricted to library');
    await verifyFrame(library);
    await click(library,'最小化');
    await expectWindow(library,'is_minimized',true);
    await desktop.evaluate(()=>window.__TAURI_INTERNALS__.invoke('library_open'));
    await expectWindow(library,'is_minimized',false);
    await library.locator('.lb-task').filter({hasText:manual}).waitFor();
    await Promise.all([library.waitForEvent('close'),click(library,'关闭窗口')]);
    await desktop.getByText(manual,{exact:true}).first().waitFor();
    await desktop.evaluate(()=>window.__TAURI_INTERNALS__.invoke('settings_open',{}));
    await settings.locator('.wp-window-actions').waitFor();
    await click(settings,'关闭窗口');
    await expectWindow(settings,'is_visible',false);
    console.log('PASS native custom controls: minimize, maximize, restore, close, settings hide and desktop persistence');
    if(process.env.WEPULSE_TEST_TOAST==='1'){
      await require('./notification.native.cjs')({desktop,db});
      return;
    }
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
d.executemany("INSERT INTO library_directory(account_id,room,username,display_name,kind,nickname,remark,alias,room_name,updated_at) VALUES ('sample-a',?,?,?,?,?,'','',?,?)",
 [('', 'trial@chatroom','交付计划群','群聊','交付计划群','',time(-4)),
  ('','quiet','演示好友','好友','演示昵称','',time(-4)),
  ('other','quiet','未选群成员','成员','演示昵称','未选群成员',time(-4)),
  ('trial@chatroom','owner','演示群主','群主','群主昵称','群主',time(-4)),
  ('trial@chatroom','quiet','未发言成员','管理员','演示昵称','未发言成员',time(-4))])
d.execute("UPDATE library_directory SET notice_flag=0 WHERE account_id='sample-a' AND room='' AND username='trial@chatroom'")
d.execute("INSERT INTO library_directory(account_id,room,username,display_name,kind,nickname,remark,alias,room_name,updated_at,notice_flag) VALUES ('sample-a','','trial-peer','项目设计','好友','项目设计','','','',?,1)",(time(-4),))
sql="INSERT INTO msg(account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,sender_id,sender_name,type_code,text,inserted_at) VALUES(?,?,'builtin',?,?,?,?,?,1,?,?)"
d.executemany(sql,(('sample-a','trial@chatroom','candidate-'+str(i),time(i-12000),time(i-12000),'sample-a' if i%2 else 'peer','我' if i%2 else '项目组','演示归档 '+str(i),time(-2)) for i in range(12000)))
d.execute("UPDATE chat_group SET my_aliases=? WHERE account_id='sample-a' AND id='trial@chatroom'",('["阿远"]',))
d.executemany("UPDATE msg SET text=? WHERE dedupe_key=?",[
 ('@阿远 请确认发布窗口','candidate-11992'),('@小周 能否补充交付说明？','candidate-11993'),
 ('@阿远 请问样稿已收齐吗？','candidate-11994')])
for pos,i,body in [(0,20,'周五前提交排期表，标明每个里程碑的负责人'),(1,5200,'确认第二轮校对时间')]:
 sid=str(9007199254740993+i)
 d.execute("UPDATE msg SET server_id=?,dedupe_key=?,text=? WHERE dedupe_key=?",(sid,'s:'+sid,body,'candidate-'+str(i)))
 d.execute("INSERT INTO library_room_pin VALUES('sample-a','trial@chatroom',?,?,?)",(sid,pos,time(-4)))
d.execute("UPDATE msg SET quote_msg_key=? WHERE dedupe_key='candidate-11989'",('s:'+str(9007199254740993+20),))
d.execute("UPDATE msg SET server_id='70111',type_code=3,text='[图片]' WHERE dedupe_key='candidate-11990'")
d.execute("UPDATE msg SET server_id='70112',type_code=34,text='[语音]' WHERE dedupe_key='candidate-11988'")
for i,(sub,body) in enumerate([(19,'[聊天记录] 小陈：样书发去校对了\\n小周：明天反馈'),(6,'[文件] 样书终版.pdf (256 B)'),(5,'[文章] 样书阅读 — 出版社 https://example.org/book'),(33,'样书预约')]):
 d.execute("UPDATE msg SET server_id=?,type_code=49,type_full=?,text=? WHERE dedupe_key=?",(str(86000+i),(sub<<32)+49,body,'candidate-'+str(11980+i)))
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
    if(process.env.WEPULSE_TEST_SWITCH==='1'){
      for(let cycle=0;cycle<6;cycle++){
        for(const other of [true,false]){
          await nav('导出中心');
          await p.locator('.ex-page').waitFor();
          await nav('账号与消息通知');
          await p.locator('.lb-account:not(:disabled)').click();
          const expected=other?'仅第二个账号可见':'下周请核对合同日期';
          const absent=other?'下周请核对合同日期':'仅第二个账号可见';
          await p.getByText(expected,{exact:true}).first().waitFor();
          assert.equal(await p.getByText(absent,{exact:true}).count(),0);
        }
      }
      assert.deepEqual(errors,[]);
      console.log('PASS native 12 profile switches with isolated chats and no lost window callbacks');
    }
    await nav('全局搜索');
    const menu=p.getByLabel('消息类型');
    await menu.click();
    await p.waitForFunction(()=>!!document.querySelector('select:open'));
    assert.equal(await menu.evaluate(el=>getComputedStyle(el,'::picker(select)').appearance),'base-select');
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('Enter');
    assert.equal(await menu.evaluate(el=>el.selectedIndex),1);
    await nav('聊天记录');
    console.log('PASS native WebView2 styled menu and keyboard selection');
    await nav('切换皮肤');
    const picker=p.getByRole('dialog',{name:'皮肤与明暗'});
    const shared=async key=>{
      const colors=[];
      for(const page of [p,desk,island]){
        await page.waitForFunction(key=>document.documentElement.dataset.skin===key,key);
        colors.push(await page.evaluate(()=>{
          const root=document.documentElement;
          return [root.dataset.finish,root.dataset.ornament,root.dataset.pale,...['base','fg','accent','density','light','sun','offset','ribbon'].map(s=>root.style.getPropertyValue('--sk-'+s))];
        }));
      }
      assert.deepEqual(colors[0],colors[1]);
      assert.deepEqual(colors[0],colors[2]);
    };
    for(const key of ['paper','board','vinyl','ink','print','glass']){
      await picker.locator('[data-sample='+key+']').click();
      await shared(key);
      const texture=await p.locator('.lb-material').evaluate(el=>getComputedStyle(el,'::before').backgroundImage);
      assert.notEqual(texture,'none');
      if(['board','paper','vinyl'].includes(key)){
        const background=el=>getComputedStyle(el).backgroundImage;
        assert.equal(texture,await desk.locator('.wp-panel').evaluate(background),key+' 主窗口和清单的实际材质');
        assert.equal(texture,await island.locator('.wp-capsule').evaluate(background),key+' 主窗口和灵动岛的实际材质');
      }
      if(key==='ink'){
        const landscape=el=>{
          const mountains=getComputedStyle(el,'::before'),sun=getComputedStyle(el,'::after');
          return [mountains.backgroundImage,mountains.opacity,Math.round(100*parseFloat(sun.left)/el.clientWidth),sun.backgroundColor];
        };
        assert.deepEqual(await p.locator('.lb-material').evaluate(landscape),await desk.locator('.wp-panel').evaluate(landscape));
      }
    }
    await p.keyboard.press('Escape');
    await p.waitForTimeout(500);
    const nativeGlass=await p.evaluate(()=>document.documentElement.dataset.libraryGlass==='true');
    const glassStyle=el=>{
      const s=getComputedStyle(el);
      return [s.backgroundImage,s.backdropFilter,s.getPropertyValue('--m-tint'),el.style.getPropertyValue('--floor')];
    };
    if(nativeGlass){
      await p.waitForFunction(()=>document.querySelector('.lb-glass')?.style.getPropertyValue('--floor'));
      await p.waitForTimeout(650);
      assert.deepEqual(await p.locator('.lb-glass').evaluate(glassStyle),await desk.locator('.wp-panel').evaluate(glassStyle));
    }else assert.equal(await p.locator('.lb-glass').count(),0);
    await nav('隐私模式');
    await p.getByText('已隐藏窗口内容').waitFor();
    assert.equal(await p.locator('.lb-glass,.lb-glint,.lb-material').count(),0);
    await click(p,'恢复显示');
    if(nativeGlass)await p.locator('.lb-glass').waitFor();
    console.log('PASS native six skins, material and color sync for library, panel and island. Windows blur accepted='+nativeGlass);
    await nav('通讯录');await click(p,'微信通讯录');
    await click(p,'演示好友');
    const common=p.getByRole('region',{name:'共同群聊'});
    const mutual=common.getByRole('button',{name:/交付计划群/});
    await mutual.waitFor();
    assert.equal(await common.getByRole('button').count(),1);
    await mutual.click();
    await p.locator('.lb-session-list button[data-selected=true]').filter({hasText:'交付计划群'}).waitFor();
    console.log('PASS native common groups from silent member, excluded unselected group, entered matching chat');
    await nav('通讯录');await click(p,'微信通讯录');
    await p.locator('.lb-data').getByRole('button',{name:'交付计划群'}).click();
    await click(p,'查看群名单');
    await p.locator('.lb-data tbody tr').first().getByText('演示群主').waitFor();
    await p.getByLabel('群成员身份').selectOption('管理员');
    await p.locator('.lb-data tbody tr').first().getByText('管理员').waitFor();
    assert.equal(await p.locator('.lb-data tbody tr').count(),1);
    await click(p,'未发言成员');
    await p.getByRole('dialog').getByText('演示昵称').waitFor();
    await p.keyboard.press('Escape');
    const memberFolder=path.join(profile,'member-output');
    fs.mkdirSync(memberFolder);
    await p.getByLabel('资料导出格式').selectOption('json');
    await click(p,'导出群名单');
    pick('选择资料导出目录',memberFolder);
    await p.getByText(/已导出 1 条资料/).waitFor();
    const memberFiles=fs.readdirSync(memberFolder);
    assert.equal(memberFiles.length,1);
    const roster=JSON.parse(fs.readFileSync(path.join(memberFolder,memberFiles[0]),'utf8'));
    assert.deepEqual(roster.map(r=>[r['群 ID'],r['成员 ID'],r['群昵称'],r['身份']]),[['trial@chatroom','quiet','未发言成员','管理员']]);
    await click(p,'发言成员');
    await p.locator('.lb-data tbody tr').first().waitFor();
    assert.equal(await p.getByText('未发言成员',{exact:true}).count(),0);
    console.log('PASS native group owner, administrator filter, profile, roster JSON and separate sender statistics');
    await nav('聊天记录');
    const session=name=>p.locator('.lb-session-list button').filter({hasText:name}).click();
    await session('项目设计');
    await click(p,'会话详情');
    const details=p.getByRole('dialog',{name:'会话详情'});
    await details.getByText('对方先开口').waitFor();
    await p.keyboard.press('Escape');
    await session('交付计划群');
    const panelPins=p.getByRole('region',{name:'群置顶消息'});
    const chatScroll=p.locator('.lb-scroll');
    const bottomGap=()=>chatScroll.evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight);
    assert.equal(await p.locator('.lb-notice').count(),0);
    await panelPins.waitFor();
    assert((await bottomGap())<2);
    await click(panelPins,'置顶消息');
    assert.equal(await panelPins.getByRole('button').count(),3);
    assert((await bottomGap())<2);
    await p.waitForFunction(()=>!document.querySelector('.lb-pins button>svg:last-child').getAnimations().length);
    if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'group-pins.png')});
    await panelPins.getByText('确认第二轮校对时间').click();
    const original=p.locator('.lb-message[data-focused=true]').filter({hasText:'确认第二轮校对时间'});
    await original.hover();
    const reading=await chatScroll.evaluate(el=>el.scrollTop);
    assert(reading>0&&(await bottomGap())>10);
    await click(panelPins,'置顶消息');
    assert.equal(await chatScroll.evaluate(el=>el.scrollTop),reading);
    await p.keyboard.press('Escape');
    assert.equal(await chatScroll.evaluate(el=>el.scrollTop),reading);
    await original.hover();
    await click(original,'转为待办');
    const pinnedDialog=p.getByRole('dialog',{name:'原话与待办'});
    assert.equal(await pinnedDialog.getByLabel('待办标题').inputValue(),'确认第二轮校对时间');
    await click(pinnedDialog,'加入待办');
    await pinnedDialog.getByText('已关联的待办').waitFor();
    await p.keyboard.press('Escape');
    await nav('待办清单');
    await p.locator('.lb-tasks .wp-row').filter({hasText:'确认第二轮校对时间'}).waitFor();
    await nav('聊天记录');await session('交付计划群');
    await panelPins.waitFor();
    console.log('PASS native group pins → original message beyond first page → linked task');
    const calendar=p.getByRole('dialog',{name:'聊天日历'});
    const dateStart=Date.now();
    await click(p,'按日期跳转');
    const day=calendar.locator('.lb-month button:enabled').first();
    await day.waitFor();
    const calendarMs=Date.now()-dateStart;
    if(await calendar.getByRole('button',{name:'上一个有消息的月份'}).isEnabled()){
      await click(calendar,'上一个有消息的月份');
      await calendar.locator('.lb-month[aria-busy=false]').waitFor();
    }
    await day.click();
    await p.locator('.lb-message[data-focused=true] .lb-text').filter({hasText:/^演示归档 0$/}).waitFor();
    await click(p,'返回最新');
    console.log('PASS native calendar to earliest message, 12001 messages, first active date visible in '+calendarMs+'ms');
    await click(p,'会话详情');
    await details.getByText('12,001',{exact:true}).waitFor();
    await click(details,'聊天海报');
    await click(details,'夜航');
    assert.equal(await details.getByLabel('显示会话名称').isChecked(),false);
    await click(details,'保存聊天海报');
    const posterPath=path.join(profile,'chat-card.png');
    try{
      pick('保存分析结果',posterPath);
      await details.getByText('已保存聊天海报').waitFor({timeout:45000});
    }
    catch(e){
      console.error('poster status',await details.locator('[role=status],[role=alert]').allTextContents());
      throw e;
    }
    const posterData=fs.readFileSync(posterPath);
    assert.equal(posterData.subarray(1,4).toString(),'PNG');
    assert.deepEqual([posterData.readUInt32BE(16),posterData.readUInt32BE(20)],[900,1230]);
    await click(details,'共同旅程');
    await details.getByText('本机最早的一条').click();
    await p.locator('.lb-message[data-focused=true] .lb-text').filter({hasText:/^演示归档 0$/}).waitFor();
    console.log('PASS native conversation details, private and group stats, poster PNG and first message of 12001');
    await nav('待办清单');
    const firstTask=p.locator('.lb-tasks .wp-row').filter({hasText:manual});
    await firstTask.getByRole('button',{name:'标为完成'}).click();
    await p.locator('.lb-undo').waitFor();
    await firstTask.waitFor({state:'detached'});
    await click(p,'撤销');
    await firstTask.waitFor();
    await p.waitForFunction(()=>!document.querySelector('[data-ritual-returning],#wp-ritual-stage .rt-return-stage'));
    assert.equal(await firstTask.count(),1);
    await nav('全局搜索');
    const input=p.getByLabel('检索正文');
    await input.fill('样书');
    const cards=p.locator('.lb-share');
    await p.waitForFunction(()=>document.querySelectorAll('.lb-share').length===4);
    assert.equal(await cards.locator('mark').count(),4);
    await cards.getByText('小周：明天反馈',{exact:true}).waitFor();
    await cards.getByText('合并转发的聊天记录').click();
    await cards.getByText('小周：明天反馈',{exact:true}).waitFor({state:'hidden'});
    await cards.getByText(/文件 · 256 字节/).waitFor();
    await cards.getByText('小程序',{exact:true}).waitFor();
    await cards.locator('summary').filter({hasText:'样书阅读'}).click();
    await cards.getByText('https://example.org/book',{exact:true}).waitFor();
    await cards.getByRole('button',{name:'复制链接'}).waitFor();
    console.log('PASS native matched cards, history preview, applet, link and file details');
    const t=Date.now();
    await input.fill('核对合同');
    const hit=p.locator('.lb-message').filter({hasText:'核对合同日期'});
    await hit.locator('mark').waitFor();
    const elapsed=Date.now()-t;
    await click(p,'保存搜索');
    await p.getByText(/已保存关键词/).waitFor();
    await click(p,'搜索记录');
    await p.locator('.lb-data tbody').getByText('核对合同',{exact:true}).click();
    await hit.locator('mark').waitFor();
    await hit.getByRole('button',{name:'收藏原话'}).click();
    await hit.getByRole('button',{name:'取消收藏'}).waitFor();
    await hit.getByRole('button',{name:'定位原话'}).click();
    const target=p.locator('.lb-message[data-focused=true]');
    await target.hover();
    await target.getByRole('button',{name:'转为待办'}).click();
    const modal=p.getByRole('dialog');
    await modal.getByLabel('待办标题').fill('核对合同日期');
    await click(p,'选择截止时间');
    const deadline=p.getByRole('dialog',{name:'选择截止时间'});
    await deadline.getByLabel('手动输入日期').fill('2032-02-29');
    await deadline.getByLabel('小时').selectOption('17');
    await deadline.getByLabel('分钟').selectOption('05');
    if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'deadline.png')});
    await deadline.getByRole('button',{name:'确定'}).click();
    assert.equal(await p.getByRole('button',{name:'选择截止时间'}).innerText(),'2032-02-29 17:05');
    await click(p,'加入待办');
    await modal.getByText('核对合同日期',{exact:true}).waitFor();
    await p.keyboard.press('Escape');
    await nav('待办清单');
    await p.locator('.lb-task').filter({hasText:'核对合同日期'}).getByText(/17:05 截止/).waitFor();
    console.log('PASS native leap day and time saved from chat, verified in task list');
    await p.locator('.lb-task').filter({hasText:manual}).waitFor();
    await nav('聊天分析');await p.locator('.an-page').waitFor();
    const review=p.getByRole('region',{name:'回复候选'});
    const reviewStarted=Date.now();
    await click(p,'等我回复');
    const question=review.locator('article').filter({hasText:'请确认发布窗口'});
    await question.waitFor();
    console.log('PASS native footprint reply scan over 12001 group messages in '+(Date.now()-reviewStarted)+'ms');
    assert.equal(await review.locator('article').count(),2);
    if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'footprint-replies.png')});
    await p.getByLabel('选择会话').selectOption('trial-peer');
    await review.getByText('当前范围没有需要核对的回复。').waitFor();
    await p.getByLabel('选择会话').selectOption('trial@chatroom');
    await question.waitFor();
    await review.getByLabel('搜索回复候选').fill('发布');
    const replyCsv=path.join(profile,'replies.csv');
    await click(review,'导出 CSV');pick('保存分析结果',replyCsv);
    await p.getByText('已保存 1 条回复候选',{exact:true}).waitFor();
    const savedReplies=fs.readFileSync(replyCsv,'utf8');
    assert(savedReplies.includes("'@阿远 请确认发布窗口")&&!savedReplies.includes('样稿已收齐'));
    await review.getByLabel('搜索回复候选').fill('项目组');
    await click(review.locator('article').filter({hasText:'样稿已收齐'}),'忽略');
    await review.getByText('1 条待核对').waitFor();
    assert.equal(await review.getByLabel('搜索回复候选').inputValue(),'项目组');
    await review.getByLabel('搜索回复候选').clear();
    const confirmReply=async(row,button,title)=>{
      await click(row,'核对');
      await modal.getByLabel('待办标题').fill(title);
      await click(modal,button);
      await modal.getByText(title,{exact:true}).waitFor();
      await p.keyboard.press('Escape');
      await review.getByText('当前范围没有需要核对的回复。').waitFor();
    };
    await confirmReply(question,'确认并加入待我处理','确认发布时间');
    await click(p,'等对方回复');
    const follow=review.locator('article').filter({hasText:'补充交付说明'});
    await follow.waitFor();
    const replyJson=path.join(profile,'replies.json');
    await click(review,'导出 JSON');pick('保存分析结果',replyJson);
    await p.getByText('已保存 1 条回复候选',{exact:true}).waitFor();
    const pendingReplies=JSON.parse(fs.readFileSync(replyJson,'utf8'));
    assert.equal(pendingReplies.direction,'followUp');
    assert.deepEqual(pendingReplies.items.map(r=>r.excerpt),['@小周 能否补充交付说明？']);
    await confirmReply(follow,'确认并加入需跟进','跟进交付说明');
    await nav('待办清单');
    await click(p,/^待我处理/);await p.locator('.lb-task').filter({hasText:'确认发布时间'}).waitFor();
    await click(p,/^需跟进/);await p.locator('.lb-task').filter({hasText:'跟进交付说明'}).waitFor();
    for(const label of ['等我回复','等对方回复']){
      await click(p,label);
      await p.getByText('当前没有需要核对的回复').waitFor();
    }
    console.log('PASS native footprint and task list agree after scoped review, ignore, filtered CSV, JSON and both buckets');
    const favoritesFile=path.join(profile,'favorites.json');
    const favoritesDir=path.join(profile,'favorites-output');
    fs.mkdirSync(favoritesDir);
    fs.writeFileSync(favoritesFile,JSON.stringify({accountId:'sample-a',favorites:[
      {id:'book',type:'聊天记录',from:'项目组',source_chat:'编辑部',summary:'样书交付安排',time:'2026-12-17 09:35',
        messages:[{senderName:'校对组',content:'扉页还有两处标点要检查。'},{text:'撤回原话',withdrawn:true},{senderName:'印务组',text:'周五前把校样寄给印厂。'}]},
      {id:'other',from:'示例',time:'2026-12-16 12:10',summary:'另一条收藏'}
    ]}));
    await nav('收藏');await click(p,'微信收藏档案');
    await click(p,'添加档案');await click(p,'选择文件并添加');
    pick('添加微信收藏档案到本机',favoritesFile);
    const parts=p.locator('.arc-parts');
    await parts.locator('summary').waitFor();
    await click(p,'档案起始日');
    const dates=p.getByRole('dialog',{name:'档案起始日'});
    await dates.getByLabel('手动输入日期').fill('2026-12-17');
    await dates.getByRole('button',{name:'2026-12-17'}).focus();
    await p.keyboard.press('Enter');
    await p.waitForFunction(()=>document.querySelectorAll('.arc-entry').length===1);
    await click(p,'档案起始日');
    await dates.getByRole('button',{name:'2026-12-17',pressed:true}).waitFor();
    await p.keyboard.press('ArrowLeft');
    await dates.locator('[aria-label="2026-12-16"]:focus').waitFor();
    await p.keyboard.press('Escape');
    assert.equal(await p.getByRole('button',{name:'档案起始日'}).innerText(),'2026-12-17');
    await click(p,'档案起始日');
    await click(dates,'清除');
    await p.waitForFunction(()=>document.querySelectorAll('.arc-entry').length===2);
    console.log('PASS native themed dates, keyboard selection, cancel and clear restore archive');
    await p.getByLabel('检索档案').fill('校样');
    await parts.locator('mark').waitFor();
    await p.waitForFunction(()=>document.querySelectorAll('.arc-entry').length===1);
    assert.equal(await parts.locator('li').count(),2);
    if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'favorite-parts.png')});
    await click(p,'将第 2 条明细转为待办');
    assert.equal(await modal.getByLabel('待办标题').inputValue(),'周五前把校样寄给印厂。');
    await click(p,'加入待办');
    await click(p,'导出 1 条');
    await modal.getByLabel('文件格式').selectOption('json');
    await click(p,'选择导出目录');
    pick('选择导出目录',favoritesDir);
    await modal.waitFor({state:'hidden'});
    const savedFavorites=JSON.parse(fs.readFileSync(path.join(favoritesDir,fs.readdirSync(favoritesDir)[0]),'utf8'));
    assert.equal(savedFavorites.items.length,1);
    assert.equal(savedFavorites.items[0].sourceChat,'编辑部');
    assert.deepEqual(savedFavorites.items[0].parts.map(x=>x.author),['校对组','印务组']);
    assert(!JSON.stringify(savedFavorites).includes('撤回原话'));
    await nav('待办清单');
    await p.locator('.lb-task').filter({hasText:'周五前把校样寄给印厂。'}).waitFor();
    console.log('PASS native nested favorites, search, selective task, filtered JSON and source');
    const inputZip=path.join(profile,'moments.zip');
    const exported=path.join(profile,'archive-output');
    fs.mkdirSync(exported);
    python(`import sys,os,json,zipfile,base64,datetime
year=datetime.date.today().year
clip=os.path.join(os.path.dirname(sys.argv[1]),'live.mp4')
with zipfile.ZipFile(os.path.join(os.path.dirname(sys.argv[1]),'moments.zip'),'w') as z:
 if os.path.isfile(clip):z.write(clip,'images/live.mp4')
 z.writestr('timeline.json',json.dumps({'accountId':'sample-a','items':[
  {'id':'sample-1','username':'trial-peer','nickname':'示例作者','timestamp':int(datetime.datetime(year,12,22,12).timestamp()),'content':'合成图片记录','media':['images/demo.png'],'likes':['小雨'],'comments':['请整理至相册']},
  {'id':'sample-2','username':'example','nickname':'示例作者','timestamp':int(datetime.datetime(year,12,16,12).timestamp()),'content':'不在导出范围',
   'media':[{'path':'images/demo.png','liveVideoPath':'images/live.mp4'},'images/demo.png'] if os.path.isfile(clip) else []}
 ]},ensure_ascii=False))
 z.writestr('images/demo.png',base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='))`);
    await nav('朋友圈');
    await click(p,'添加档案');await click(p,'选择文件并添加');
    pick('添加朋友圈档案到本机',inputZip);
    await p.locator('.arc-entry').filter({hasText:'合成图片记录'}).waitFor();
    if(livePhoto){
      const live=p.locator('.arc-entry').filter({hasText:'不在导出范围'});
      await click(live,'查看实况照片');
      assert.equal(await live.locator('.arc-grid .arc-preview').count(),2);
      assert.equal(await live.locator('.arc-wide .arc-preview').count(),1);
      await click(p,'播放实况');
      await p.waitForFunction(()=>{const clip=document.querySelector('.arc-wide video');
        return clip?.videoWidth===160&&clip.muted&&clip.currentTime>0;});
      const clipFolder=path.join(profile,'live-copy');
      fs.mkdirSync(clipFolder);
      await click(p,'另存实况视频');
      pick('选择附件保存目录',clipFolder);
      await p.locator('.arc-wide').getByText(/已保存为 WePulse-/).waitFor();
      const clips=fs.readdirSync(clipFolder);
      assert.equal(clips.length,1);
      assert(fs.readFileSync(path.join(clipFolder,clips[0])).equals(fs.readFileSync(path.join(profile,'live.mp4'))));
      await click(p,'返回照片');
      await p.waitForFunction(()=>document.querySelector('.arc-wide img')?.naturalWidth===1);
      await p.getByRole('button',{name:'另存照片'}).waitFor();
      await p.keyboard.press('ArrowRight');
      await p.getByRole('button',{name:'另存附件'}).waitFor();
      await p.keyboard.press('ArrowLeft');
      await p.getByRole('button',{name:'另存照片'}).waitFor();
      await click(p.locator('.arc-wide'),'下一项');
      assert.equal(await p.getByRole('button',{name:'播放实况'}).count(),0);
      await click(p.locator('.arc-wide'),'上一项');
      await p.getByRole('button',{name:'播放实况'}).waitFor();
      await p.keyboard.press('Escape');
      console.log('PASS native live photo, muted MP4 playback, still image and next/previous');
      const archiveHtml=path.join(profile,'offline-html');
      fs.mkdirSync(archiveHtml);
      await click(p,'导出 2 条');
      await modal.getByLabel('文件格式').selectOption('html');
      await click(p,'选择导出目录');
      pick('选择导出目录',archiveHtml);
      await modal.waitFor({state:'hidden'});
      python(`import pathlib,sys,zipfile
root=pathlib.Path(sys.argv[1]).parent/'offline-html'
file,=root.glob('*.zip')
with zipfile.ZipFile(file) as z:
 for name in z.namelist():
  assert not name.startswith('/') and '..' not in pathlib.PurePath(name).parts
  assert name.endswith('.html') or name.startswith('media/')
  target=root/('reader.html' if name.endswith('.html') else name)
  target.parent.mkdir(exist_ok=True)
  target.write_bytes(z.read(name))`);
      const offline=await chromium.launch({channel:'msedge',headless:true});
      try{
        const page=await offline.newPage({viewport:{width:425,height:660}});
        const external=[];
        page.on('request',req=>{if(!req.url().startsWith('file:'))external.push(req.resourceType());});
        await page.context().setOffline(true);
        await page.goto(require('node:url').pathToFileURL(path.join(archiveHtml,'reader.html')).href);
        await page.getByText('请整理至相册',{exact:true}).waitFor();
        assert.equal(await page.locator('article').count(),2);
        assert.equal(await page.locator('figure video[poster]').count(),1);
        await page.getByRole('link',{name:'日期索引',exact:true}).click();
        assert.equal(await page.locator('#dates:target nav a').count(),2);
        await page.locator('#dates nav a').first().click();
        assert.equal(await page.locator('h2:target').count(),1);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        await page.locator('video').evaluate(async v=>{await v.play();});
        await page.waitForFunction(()=>document.querySelector('video').currentTime>0);
        await page.locator('video').evaluate(v=>v.pause());
        await page.emulateMedia({colorScheme:'dark'});
        if(process.env.WEPULSE_SCREEN_DIR)await page.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'offline-reader.png'),fullPage:true});
        await page.getByRole('link',{name:'查看静图'}).click();
        await page.waitForFunction(()=>document.contentType==='image/png');
        assert.deepEqual(external,[]);
      }finally{await offline.close();}
      console.log('PASS native HTML export, offline Edge index, live photo, full still, comments, no network');
      const momentsDir=path.join(profile,'arkme-moments');
      fs.mkdirSync(momentsDir);
      await click(p,'导出 2 条');
      await modal.getByLabel('文件格式').selectOption('arkme-json');
      await modal.getByText(/保留作者、点赞和评论/).waitFor();
      if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'arkme-moments.png')});
      await click(p,'选择导出目录');
      pick('选择导出目录',momentsDir);
      await modal.waitFor({state:'hidden'});
      python(`import sys,json,pathlib,zipfile
root=pathlib.Path(sys.argv[1]).parent
file,=(root/'arkme-moments').glob('*.zip')
with zipfile.ZipFile(file) as z,zipfile.ZipFile(root/'moments.zip') as original:
 name,=[n for n in z.namelist() if n.endswith('.arkme.json')]
 doc=json.loads(z.read(name))
 assert doc['format']=='arkmejson' and doc['totalPosts']==len(doc['posts'])==2
 one,two=doc['posts']
 assert one['username']=='trial-peer' and one['likes']==['小雨']
 assert one['comments'][0]['content']=='请整理至相册'
 still,ordinary=two['media']
 assert 'livePhoto' not in ordinary
 assert z.read(still['localPath'])==original.read('images/demo.png')
 assert z.read(still['livePhoto']['localPath'])==original.read('images/live.mp4')`);
      await click(p,'添加档案');await click(p,'选择文件并添加');
      pick('添加朋友圈档案到本机',path.join(momentsDir,fs.readdirSync(momentsDir)[0]));
      await modal.waitFor({state:'hidden'});
      await p.getByRole('button',{name:'导出 2 条'}).waitFor();
      await click(live,'查看实况照片');await click(p,'播放实况');
      await p.waitForFunction(()=>document.querySelector('.arc-wide video')?.currentTime>0);
      await p.keyboard.press('Escape');
      console.log('PASS native Arkme moments reimport, no duplicate, exact image and motion bytes, live playback');
    }
    await p.getByLabel('检索档案').fill('请整理');
    await p.waitForFunction(()=>document.querySelectorAll('.arc-entry').length===1);
    await click(p,'查看图片');
    await p.waitForFunction(()=>document.querySelector('.arc-wide img')?.naturalWidth===1);
    await p.keyboard.press('Escape');
    await click(p,'从档案添加待办');
    await modal.getByLabel('待办标题').fill('整理周末相册');
    await click(p,'加入待办');
    await click(p,'导出 1 条');
    await modal.getByLabel('文件格式').selectOption('json');
    await click(p,'选择导出目录');
    pick('选择导出目录',exported);
    await modal.waitFor({state:'hidden'});
    assert.equal(fs.readdirSync(exported).length,1);
    python(`import sys,os,zipfile,json,pathlib
file,=pathlib.Path(os.path.dirname(sys.argv[1]),'archive-output').glob('*.zip')
with zipfile.ZipFile(file) as z:
 data=json.loads(z.read(next(n for n in z.namelist() if n.endswith('.json'))))
 row,=data['items']
 assert row['text']=='合成图片记录' and row['likes']==['小雨'] and row['comments']==['请整理至相册']
 assert z.read(row['media'][0])[1:4]==b'PNG'`);
    await nav('待办清单');
    await p.locator('.lb-task').filter({hasText:'整理周末相册'}).waitFor();
    console.log('PASS native system picker, ZIP, image, comment search, task and filtered JSON with attachment');
    await nav('其他资料');await click(p,'朋友圈互动');
    await p.getByLabel('互动类型').selectOption('评论');
    const interactionOutput=path.join(profile,'interaction-output');
    fs.mkdirSync(interactionOutput);
    await p.locator('.lb-data tbody').getByText('请整理至相册').waitFor();
    await p.getByLabel('资料导出格式').selectOption('json');
    await click(p,'导出朋友圈互动');
    pick('选择资料导出目录',interactionOutput);
    await p.getByText(/已导出 1 条资料 · 朋友圈互动/).waitFor();
    const interactions=JSON.parse(fs.readFileSync(path.join(interactionOutput,fs.readdirSync(interactionOutput)[0]),'utf8'));
    assert.deepEqual(interactions.map(r=>[r['类别'],r['互动']]),[['评论','请整理至相册']]);
    await p.locator('.lb-data tbody').getByText('请整理至相册').click();
    await p.locator('.arc-entry').filter({hasText:'合成图片记录'}).waitFor();
    assert.equal(await p.locator('.arc-entry').count(),1);
    console.log('PASS native saved search, JSON interaction export and exact archive navigation');
    await nav('年度报告');
    const annual=p.locator('.an-year-chats');
    const month=annual.locator('.an-month-list button');
    await month.waitFor();
    assert.match(await month.innerText(),/项目设计/);
    assert.deepEqual(await annual.locator('dd').allTextContents(),['1','1','1']);
    assert.equal(await p.getByLabel('包含群聊').isChecked(),false);
    await annual.scrollIntoViewIfNeeded();
    if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'annual-friends.png')});
    const saveAnnual=async (label,format)=>{
      const target=path.join(profile,'annual.'+format);
      await click(p,label);
      pick('保存分析结果',target);
      await p.getByText(format.toUpperCase()+' 已保存',{exact:true}).waitFor();
      return fs.readFileSync(target,'utf8');
    };
    const stats=JSON.parse(await saveAnnual('完整 JSON','json'));
    assert.equal(stats.people.length,1);
    assert.equal(stats.annual.months[0].name,'项目设计');
    assert.equal(stats.annual.months[0].messages,1);
    assert.deepEqual([stats.annual.posts,stats.annual.likes,stats.annual.comments],[1,1,1]);
    const annualCsv=await saveAnnual('汇总 CSV','csv');
    assert(annualCsv.includes('"好友动态","收到的赞","收到的评论"\r\n"1","1","1"'));
    assert(annualCsv.includes('"项目设计","1"')&&!annualCsv.includes('交付计划群'));
    await p.getByLabel('包含群聊').check();
    await p.locator('.an-person').filter({hasText:'交付计划群'}).waitFor();
    assert.match(await month.innerText(),/项目设计/);
    await click(p,'双人报告');
    await p.getByLabel('选择朋友').selectOption('trial-peer');
    await annual.getByText('每月聊天',{exact:true}).waitFor();
    assert.deepEqual(await annual.locator('dd').allTextContents(),['1','1','1']);
    await month.click();
    await p.locator('.lb-message[data-focused=true]').filter({hasText:'下周二交付设计图'}).waitFor();
    console.log('PASS native annual CSV and JSON, group opt-in, pair, matched moments only, first message navigation');
    python(`import sys,os,json,zipfile,sqlite3,datetime,base64
root=os.path.dirname(sys.argv[1])
db=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True)
at,=db.execute("SELECT sent_at_utc FROM msg WHERE server_id='70111'").fetchone()
with zipfile.ZipFile(os.path.join(root,'moments.zip')) as source,zipfile.ZipFile(os.path.join(root,'chat.zip'),'w') as z:
 avatar='data:image/png;base64,'+base64.b64encode(source.read('images/demo.png')).decode()
 z.writestr('chat.json',json.dumps({'chatlab':{'version':'0.0.2'},
  'meta':{'platform':'wechat','ownerId':'sample-a','groupId':'trial@chatroom','name':'交付计划群','type':'group','groupAvatar':avatar},
  'members':[{'platformId':'peer','accountName':'合成成员','avatar':avatar}],
  'messages':[{'platformMessageId':'70111','sender':'peer','timestamp':int(datetime.datetime.fromisoformat(at.replace('Z','+00:00')).timestamp()),'mediaPath':'image.png'}]}))
 z.writestr('image.png',source.read('images/demo.png'))`);
    await nav('图片与视频');
    await click(p,'本机媒体档案');
    await click(p,'添加档案');await click(p,'选择文件并添加');
    pick('添加聊天媒体档案到本机',path.join(profile,'chat.zip'));
    await click(p,'定位聊天原话');
    const photo=p.locator('.lb-message[data-focused=true] .lb-attachment');
    await photo.locator('img').waitFor();
    await p.waitForFunction(()=>['.lb-session-list','.lb-message[data-focused=true]']
      .every(s=>document.querySelector(s+' .lb-avatar img')?.naturalWidth===1));
    await click(photo,'查看图片');
    await p.waitForFunction(()=>document.querySelector('.arc-wide img')?.naturalWidth===1);
    const single=path.join(profile,'one-attachment');
    fs.mkdirSync(single);
    await click(p,'另存附件');
    pick('选择附件保存目录',single);
    const status=p.locator('.arc-wide small[role="status"]');
    try{
      await status.filter({hasText:/已保存为 WePulse-/}).waitFor();
    }catch(error){
      console.error('Attachment save diagnostic',fs.readdirSync(single).length,
        await status.evaluateAll(nodes=>nodes.map(n=>({notice:n.innerText,width:n.clientWidth,height:n.clientHeight,
          busy:n.previousElementSibling?.disabled}))));
      throw error;
    }
    const saved=fs.readdirSync(single);
    assert.equal(saved.length,1);
    assert.match(saved[0],/\.png$/);
    assert.equal(fs.readFileSync(path.join(single,saved[0])).subarray(1,4).toString(),'PNG');
    await p.keyboard.press('Escape');
    await nav('图片与视频');
    await p.locator('.lb-gallery .lb-attachment img').waitFor();
    await p.locator('.wall-tile').hover();
    await click(p,'查看媒体档案');
    await p.getByRole('button',{name:'查看全部媒体'}).waitFor();
    await click(p,'定位聊天原话');
    await photo.waitFor();
    await click(p,'导出记录');
    await p.getByLabel('文件格式').selectOption('chatlab-json');
    const avatars=p.getByLabel('附上本机会话和成员头像');
    assert.equal(await avatars.isChecked(),false);
    await avatars.check();
    const packMedia=p.getByLabel('打包已关联的本机媒体');
    assert.equal(await packMedia.isChecked(),false);
    await packMedia.check();
    const choices=p.getByRole('group',{name:'选择附件类型'});
    assert.equal(await choices.getByLabel('PDF 和 TXT').isChecked(),false);
    assert.equal(await choices.getByLabel('办公文档').isChecked(),false);
    for(const label of ['图片','视频','语音','表情'])await choices.getByLabel(label,{exact:true}).uncheck();
    await p.getByText('请勾选需要的附件，或关闭打包。').waitFor();
    assert.equal(await p.getByRole('button',{name:'开始导出'}).isEnabled(),false);
    await choices.getByLabel('图片',{exact:true}).check();
    assert.equal(await p.getByLabel('附上音频档案中的转写').count(),0);
    const chatFolder=path.join(profile,'packed-chat');
    fs.mkdirSync(chatFolder);
    await click(p,'选择目录');pick('选择导出目录',chatFolder);
    await click(p,'开始导出');
    await p.locator('.ex-entry').filter({hasText:'ChatLab JSON · 已完成'}).waitFor({timeout:30000});
    await p.locator('.ex-entry').filter({hasText:'聊天记录 · ChatLab JSON · 已完成'}).getByText(/1 件媒体/).waitFor();
    if(livePhoto){
      const momentsReport=p.locator('.ex-entry').filter({hasText:'朋友圈 · Arkme JSON · 已完成'});
      await momentsReport.getByText('2 条记录 · 4 件媒体',{exact:true}).waitFor();
      await momentsReport.getByText(fs.readdirSync(path.join(profile,'arkme-moments'))[0],{exact:true}).waitFor();
    }
    python(`import sys,json,pathlib,zipfile
file,=(pathlib.Path(sys.argv[1]).parent/'packed-chat').glob('*.zip')
with zipfile.ZipFile(file) as z:
 data=json.loads(z.read('messages.chatlab.json'))
 assert data['meta']['groupId']=='trial@chatroom' and len(data['messages'])==12001
 assert data['meta']['platform']=='weixin'
 assert data['meta']['groupAvatar'].startswith('data:image/png;base64,')
 assert next(m for m in data['members'] if m['platformId']=='peer')['avatar']==data['meta']['groupAvatar']
 photo,=[r for r in data['messages'] if r.get('mediaPath')]
 assert photo['platformMessageId']=='70111' and z.read(photo['mediaPath'])[1:4]==b'PNG' and len(z.namelist())==2`);
    console.log('PASS native ChatLab group and member avatars, 12001 messages and one matched local PNG');
    await p.locator('.ex-nav').getByRole('button',{name:'聊天记录',exact:true}).click();
    await p.getByLabel('文件格式').selectOption('arkme-json');
    assert.equal(await avatars.count(),0);
    assert.equal(await packMedia.isChecked(),true);
    await click(p,'开始导出');
    await p.locator('.ex-entry').filter({hasText:'聊天记录 · Arkme JSON · 已完成'}).waitFor({timeout:30000});
    assert.equal(await p.locator('.ex-page').evaluate(el=>el.scrollTop),0);
    const latest=p.locator('.ex-entry').first();
    assert.match(await latest.locator('strong').innerText(),/聊天记录 · Arkme JSON · 已完成/);
    assert(await latest.locator('strong').evaluate(el=>el.getBoundingClientRect().top>=document.querySelector('.wp-windowbar').getBoundingClientRect().bottom));
    if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'export-history.png')});
    python(`import sys,json,pathlib,zipfile
folder=pathlib.Path(sys.argv[1]).parent/'packed-chat'
files=list(folder.glob('*.zip'))
assert len(files)==2
seen=0
for file in files:
 with zipfile.ZipFile(file) as z:
  if 'messages.arkme.json' not in z.namelist():continue
  seen+=1
  data=json.loads(z.read('messages.arkme.json'))
  assert data['session']['wxid']=='trial@chatroom' and data['session']['type']=='群聊'
  assert data['session']['messageCount']==len(data['messages'])==12001
  senders={s['senderID']:s['wxid'] for s in data['senders']}
  assert set(senders.values())=={'sample-a','peer'}
  assert all(senders[m['senderID']]==('sample-a' if m['isSend'] else 'peer') for m in data['messages'])
  ids={m['platformMessageId'] for m in data['messages']}
  assert {str(9007199254740993+i) for i in (20,5200)}<=ids
  assert not any(m['content'] in ('仅第二个账号可见','未选中的测试原话') for m in data['messages'])
  photo,=[r for r in data['messages'] if r.get('mediaPath')]
  assert photo['platformMessageId']=='70111' and z.read(photo['mediaPath'])[1:4]==b'PNG' and len(z.namelist())==2
assert seen==1`);
    await p.locator('.ex-nav').getByRole('button',{name:'聊天记录',exact:true}).click();
    await p.getByLabel('文件格式').selectOption('chatlab-jsonl');
    await p.locator('.ex-options').getByLabel('消息类型').selectOption('custom');
    await p.getByRole('group',{name:'选择消息类型'}).getByLabel('图片',{exact:true}).check();
    await click(p,'开始导出');
    await p.locator('.ex-entry').filter({hasText:'聊天记录 · ChatLab JSONL · 已完成'}).waitFor({timeout:30000});
    python(`import sys,json,pathlib,zipfile
folder=pathlib.Path(sys.argv[1]).parent/'packed-chat'
file,=folder.glob('*.chatlab.jsonl.zip')
with zipfile.ZipFile(file) as z:
 header,a,b,msg=[json.loads(line) for line in z.read('messages.chatlab.jsonl').splitlines()]
 assert header['meta']['platform']=='weixin' and header['meta']['ownerId']=='sample-a'
 assert {a['platformId'],b['platformId']}=={'sample-a','peer'}
 assert msg['sender']=='peer' and msg['platformMessageId']=='70111' and msg['type']==1
 assert z.read(msg['mediaPath'])[1:4]==b'PNG'`);
    console.log('PASS native ChatLab JSONL image-only export keeps the non-speaking owner');
    if(process.env.WEPULSE_TEST_ARKME_DIR){
      for(const name of fs.readdirSync(chatFolder)){
        if(name.endsWith('.zip'))fs.copyFileSync(path.join(chatFolder,name),
          path.join(process.env.WEPULSE_TEST_ARKME_DIR,name),fs.constants.COPYFILE_EXCL);
      }
    }
    console.log('PASS native Arkme JSON group senders, 12001 messages, long IDs and one matched PNG');
    await p.locator('.ex-nav').getByRole('button',{name:'聊天记录',exact:true}).click();
    await p.getByLabel('文件格式').selectOption('html');
    await p.locator('.ex-options').getByRole('combobox',{name:'消息类型',exact:true}).selectOption('all');
    assert.equal(await avatars.isChecked(),false);
    await avatars.check();
    await packMedia.uncheck();
    await click(p,'开始导出');
    await p.locator('.ex-entry').filter({hasText:'聊天记录 · HTML 网页 · 已完成'}).waitFor({timeout:30000});
    const pageFile=fs.readdirSync(chatFolder).find(name=>name.endsWith('.html'));
    assert(pageFile);
    const chatHtml=path.join(chatFolder,pageFile);
    const htmlSize=fs.statSync(chatHtml).size;
    const reader=await chromium.launch({channel:'msedge',headless:true});
    try{
      const page=await reader.newPage({viewport:{width:425,height:720}});
      const external=[];
      page.on('request',req=>{if(!/^(file|data):/.test(req.url()))external.push(req.resourceType());});
      await page.context().setOffline(true);
      await page.goto(require('node:url').pathToFileURL(chatHtml).href,{timeout:60000});
      assert.equal(await page.locator('article').count(),12001);
      assert.equal(await page.locator('svg image').count(),2);
      assert.equal(await page.locator('.cover .portrait').count(),1);
      assert.ok(await page.locator('svg image').evaluateAll(async nodes=>{
        for(const node of nodes){
          const img=new Image();img.src=node.getAttribute('href');await img.decode();
          if(img.naturalWidth!==1)return false;
        }
        return true;
      }));
      assert.ok(await page.locator('article use').count()>5900);
      assert.ok(await page.locator('article use').first().evaluate(el=>el.getBBox().width>0));
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      await page.locator('a.reply').click();
      await page.locator('article:target').getByText('周五前提交排期表，标明每个里程碑的负责人',{exact:true}).waitFor();
      await page.emulateMedia({colorScheme:'dark'});
      if(process.env.WEPULSE_SCREEN_DIR)await page.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'chat-html-reply.png')});
      assert.deepEqual(external,[]);
    }finally{await reader.close();}
    console.log('PASS native offline HTML, 12001 rows, 2 embedded portraits, scoped quote jump, '+htmlSize+' bytes');
    if(process.env.WEPULSE_TEST_INCREMENTAL==='1'){
      await require('./incremental.native.cjs')({p,click,python,chatFolder});
    }
    await nav('图片与视频');
    await p.locator('.wall-tile').hover();
    await click(p,'查看媒体档案');
    await click(p,'清除本机档案');await click(p,'确认清除');
    await p.locator('.arc-blank').waitFor();
    await nav('聊天记录');
    await p.locator('.lb-session-list button').first().waitFor();
    assert.equal(await p.locator('.lb-avatar img').count(),0);
    await nav('图片与视频');
    await p.locator('.lb-gallery .lb-message .lb-text').waitFor();
    assert.equal(await p.locator('.lb-attachment').count(),0);
    console.log('PASS native ChatLab ZIP → visible message → media wall → original archive → cleared attachment');
    if(process.env.WEPULSE_TEST_OFFICE==='1'){
      // 可选的真实格式样件由 python-docx、openpyxl、python-pptx 生成，仅修改本次隔离库。
      python(`import sys,json,sqlite3,pathlib,zipfile
from docx import Document
from openpyxl import Workbook
from pptx import Presentation
root=pathlib.Path(sys.argv[1]).parent
doc=Document();doc.add_paragraph('合成验收说明');doc.save(root/'demo.docx')
book=Workbook();book.active['A1']='合成排期';book.save(root/'demo.xlsx')
slides=Presentation();slides.slides.add_slide(slides.slide_layouts[0]).shapes.title.text='合成汇报';slides.save(root/'demo.pptx')
db=sqlite3.connect(sys.argv[1])
rows=[]
with zipfile.ZipFile(root/'office.zip','w') as z:
 for i,ext in enumerate(['docx','xlsx','pptx']):
  sid=str(89000+i)
  title='[文件] 交付计划.'+ext
  key='candidate-'+str(11970+2*i)
  db.execute("UPDATE msg SET server_id=?,type_code=49,type_full=?,text=? WHERE dedupe_key=?",(sid,(6<<32)+49,title,key))
  stamp,=db.execute("SELECT unixepoch(sent_at_utc) FROM msg WHERE dedupe_key=?",(key,)).fetchone()
  name='demo.'+ext
  rows.append({'platformMessageId':sid,'sender':'peer','timestamp':stamp,'mediaPath':name,'type':4,'content':title})
  z.write(root/name,name)
 z.writestr('chat.json',json.dumps({'chatlab':{'version':'0.0.2'},'meta':{'platform':'wechat','ownerId':'sample-a','groupId':'trial@chatroom','name':'交付计划群','type':'group'},'messages':rows}))
db.commit()`);
      await click(p,'本机媒体档案');
      await click(p,'添加档案');await click(p,'选择文件并添加');
      pick('添加聊天媒体档案到本机',path.join(profile,'office.zip'));
      const officeFolder=path.join(profile,'office-out');
      fs.mkdirSync(officeFolder);
      for(const ext of ['DOCX','XLSX','PPTX']){
        await click(p,'查看'+ext+'附件');
        await modal.getByText(ext+' 文件',{exact:false}).waitFor();
        await modal.evaluate(el=>Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished)));
        assert(await modal.evaluate(el=>{
          const title=el.querySelector('h2').getBoundingClientRect(), frame=el.getBoundingClientRect();
          return title.left>=frame.left+12&&title.right<frame.right&&el.scrollWidth<=el.clientWidth;
        }),'文件详情标题应完整可见');
        if(ext==='XLSX'&&process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'office-file.png')});
        await click(modal,'另存附件');pick('选择附件保存目录',officeFolder);
        await modal.locator('small[role="status"]').filter({hasText:/已保存为 WePulse-/}).waitFor();
        const suffix='.'+ext.toLowerCase();
        const saved=fs.readdirSync(officeFolder).filter(s=>s.endsWith(suffix));
        assert.equal(saved.length,1);
        assert.deepEqual(fs.readFileSync(path.join(officeFolder,saved[0])),fs.readFileSync(path.join(profile,'demo'+suffix)));
        await p.keyboard.press('Escape');
      }
      await click(p.locator('.arc-entry').filter({hasText:'交付计划.xlsx'}),'定位聊天原话');
      await p.locator('.lb-message[data-focused=true]').getByRole('button',{name:'查看XLSX附件'}).waitFor();
      await click(p,'导出记录');
      await p.getByLabel('文件格式').selectOption('chatlab-json');
      await packMedia.check();
      await choices.getByLabel('办公文档').check();
      for(const label of ['图片','视频','语音','表情','PDF 和 TXT'])await choices.getByLabel(label,{exact:true}).uncheck();
      await click(p,'更改目录');pick('选择导出目录',officeFolder);
      await click(p,'开始导出');
      await p.locator('.ex-entry').filter({hasText:'聊天记录 · ChatLab JSON · 已完成'}).getByText(/3 件媒体/).waitFor({timeout:30000});
      python(`import sys,pathlib,zipfile,json
root=pathlib.Path(sys.argv[1]).parent
file,=(root/'office-out').glob('*.zip')
with zipfile.ZipFile(file) as z:
 data=json.loads(z.read('messages.chatlab.json'))
 docs={r['platformMessageId']:r['mediaPath'] for r in data['messages'] if r.get('mediaPath')}
 assert len(docs)==3 and len(z.namelist())==4
 for i,ext in enumerate(['docx','xlsx','pptx']):
  name=docs[str(89000+i)]
  assert name.endswith('.'+ext) and z.read(name)==(root/('demo.'+ext)).read_bytes()`);
      await nav('图片与视频');await click(p,'本机媒体档案');
      await click(p,'清除本机档案');await click(p,'确认清除');
      await p.locator('.arc-blank').waitFor();
      await nav('图片与视频');
      console.log('PASS native DOCX, XLSX and PPTX → exact local copies, original message, opt-in ChatLab ZIP and clear');
    }
    if(livePhoto){
      // 单件导出核对完成后，再给隔离库添加跨日期私聊媒体。
      const day=python(`import sys,sqlite3,json,zipfile,datetime,pathlib
root=pathlib.Path(sys.argv[1]).parent
db=sqlite3.connect(sys.argv[1])
at,=db.execute("SELECT unixepoch(sent_at_utc) FROM msg WHERE server_id='70111'").fetchone()
print(datetime.datetime.fromtimestamp(at).date())
rows=[]
for i,(code,media) in enumerate([(3,'chat-card.png'),(43,'live.mp4'),(3,None)]):
 stamp=at-86400-i*60
 iso=datetime.datetime.fromtimestamp(stamp,datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
 sid=str(73001+i)
 db.execute("""INSERT INTO msg(account_id,group_id,source,dedupe_key,sent_at,sent_at_utc,sender_id,sender_name,type_code,text,inserted_at,server_id)
 VALUES('sample-a','trial-peer','builtin',?,?,?,'trial-peer','项目设计',?,?,?,?)""",('wall-'+sid,iso,iso,code,'[视频]' if code==43 else '[图片]',iso,sid))
 if media: rows.append({'platformMessageId':sid,'sender':'trial-peer','timestamp':stamp,'mediaPath':media})
db.commit()
with zipfile.ZipFile(root/'private.zip','w') as z:
 z.writestr('chat.json',json.dumps({'chatlab':{'version':'0.0.2'},'meta':{'platform':'wechat','ownerId':'sample-a','peerId':'trial-peer','type':'private','name':'项目设计'},'messages':rows}))
 for r in rows:z.write(root/r['mediaPath'],r['mediaPath'])`).trim();
      await click(p,'本机媒体档案');
      for(const [file,count] of [['chat.zip',1],['private.zip',3]]){
        await click(p,'添加档案');await click(p,'选择文件并添加');
        pick('添加聊天媒体档案到本机',path.join(profile,file));
        await p.getByRole('button',{name:'导出 '+count+' 条',exact:true}).waitFor();
      }
      await nav('图片与视频');
      const tiles=p.locator('.wall-tile');
      await p.waitForFunction(()=>document.querySelector('.wall-tile video')?.videoWidth===160);
      assert.equal(await tiles.count(),3);
      assert.equal(await tiles.nth(1).locator('.wall-source').getByText('项目设计',{exact:true}).count(),1);
      assert.equal(await p.locator('.wall-missing').count(),1);
      assert(await p.locator('.wall-missing').getByText('本机无原件').isVisible());
      assert.equal(await p.evaluate(async()=>{
        const invoke=window.__TAURI_INTERNALS__.invoke;
        const {items}=await invoke('library_page',{query:{category:'media'}});
        try{await invoke('library_media',{messageId:items[0].id,handle:items[1].attachment.files[0].handle});return false;}
        catch(e){return e.userMessage.includes('原话或附件已不可用');}
      }),true);
      await tiles.nth(1).hover();
      if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'media-wall.png')});
      await click(tiles.first(),'查看图片');
      await modal.getByText('交付计划群',{exact:true}).waitFor();
      assert(await modal.getByRole('button',{name:'上一项'}).isDisabled());
      await p.keyboard.press('ArrowRight');
      await modal.getByText('项目设计',{exact:true}).waitFor();
      await p.waitForFunction(()=>document.querySelector('.arc-wide img')?.naturalWidth===900);
      await click(modal,'查看实际尺寸');
      assert(await modal.locator('.arc-photo').evaluate(el=>el.scrollTop>0&&el.querySelector('img').clientWidth===900));
      await click(modal,'适应窗口');
      assert(await modal.locator('.arc-photo').evaluate(el=>el.scrollTop===0&&el.querySelector('img').clientWidth<900));
      const destination=path.join(profile,'wall-save');
      fs.mkdirSync(destination);
      await click(modal,'另存附件');
      pick('选择附件保存目录',destination);
      await status.filter({hasText:/已保存为 WePulse-/}).waitFor();
      assert.deepEqual(fs.readFileSync(path.join(destination,fs.readdirSync(destination)[0])),posterData);
      await click(modal,'下一项');
      await p.waitForFunction(()=>document.querySelector('.arc-wide video')?.videoWidth===160);
      assert(await modal.getByRole('button',{name:'下一项'}).isDisabled());
      assert.equal(await status.innerText(),'');
      await p.keyboard.press('Escape');
      await tiles.first().locator('button:focus').waitFor();
      await p.getByLabel('选择会话',{exact:true}).selectOption('trial-peer');
      await p.waitForFunction(()=>document.querySelectorAll('.wall-tile').length===2);
      await p.getByLabel('消息类型',{exact:true}).selectOption('video');
      await p.waitForFunction(()=>document.querySelectorAll('.wall-tile').length===1);
      await click(tiles.first(),'查看视频');
      assert.equal(await modal.getByRole('button',{name:'下一项'}).count(),0);
      await p.keyboard.press('Escape');
      await click(p,'重置');
      await tiles.nth(2).waitFor();
      await click(p,'选择日期');await click(p,'开始日期');
      await modal.getByLabel('手动输入日期').fill(day);
      await modal.getByLabel('手动输入日期').press('Enter');
      await p.waitForFunction(()=>document.querySelectorAll('.wall-tile').length===1);
      assert.match(await tiles.first().innerText(),/交付计划群/);
      await click(p,'重置');
      await tiles.nth(2).waitFor();
      await click(tiles.first(),'查看图片');
      await click(modal,'下一项');await click(modal,'定位原话');
      await p.waitForFunction(()=>document.querySelector('.lb-message[data-focused=true] .lb-attachment img')?.naturalWidth===900);
      await nav('图片与视频');await click(p,'本机媒体档案');
      await click(p,'清除本机档案');await click(p,'确认清除');
      await p.locator('.arc-blank').waitFor();
      await nav('图片与视频');
      await p.waitForFunction(()=>document.querySelectorAll('.wall-missing').length===4);
      assert.equal(await tiles.count(),0);
      console.log('PASS native cross-chat media wall, date and type filters, handle mismatch, saved bytes, focus and source');
    }
    const avatarFile=path.join(profile,'members.jsonl');
    const avatarUri='data:image/png;base64,'+fs.readFileSync(path.join(single,saved[0])).toString('base64');
    fs.writeFileSync(avatarFile,[
      {_type:'header',chatlab:{version:'0.0.2'},meta:{platform:'wechat',ownerId:'sample-a',groupId:'trial@chatroom',name:'交付计划群',type:'group',groupAvatar:avatarUri}},
      {_type:'member',platformId:'peer',accountName:'合成成员',avatar:avatarUri},
      {_type:'member',platformId:'sample-a',accountName:'我',avatar:avatarUri},
    ].map(row=>JSON.stringify(row)).join('\r\n'));
    await click(p,'本机媒体档案');
    await click(p,'添加档案');await click(p,'选择文件并添加');
    pick('添加聊天媒体档案到本机',avatarFile);
    await p.locator('.arc-head').getByText(/3 张头像/).waitFor();
    await nav('聊天记录');await session('交付计划群');
    await click(p,'会话详情');await click(details,'会话头像');
    await details.locator('.cd-avatars .lb-avatar img').waitFor();
    await click(details,'检查头像来源');
    await details.getByText('本机头像已齐全').waitFor();
    assert.equal(await details.getByRole('button',{name:/确认下载/}).count(),0);
    assert(await desk.evaluate(()=>window.__TAURI_INTERNALS__.invoke('library_avatars',
      {request:{action:'check',room:'trial@chatroom'}}).then(()=>false,()=>true)));
    assert(await p.evaluate(()=>window.__TAURI_INTERNALS__.invoke('library_avatars',
      {request:{action:'check',room:'other'}}).then(()=>false,()=>true)));
    if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'avatars-cached.png')});
    await p.keyboard.press('Escape');
    console.log('PASS native conversation avatar check: all cached, no download, unauthorized chat and panel rejected');
    await nav('通讯录');
    await p.waitForFunction(()=>document.querySelector('.lb-data .lb-avatar img')?.naturalWidth===1);
    await click(p,'发言成员');
    await p.waitForFunction(()=>document.querySelector('.lb-data .lb-avatar img')?.naturalWidth===1);
    await nav('图片与视频');await click(p,'本机媒体档案');
    await click(p,'清除本机档案');await click(p,'确认清除');
    await p.locator('.arc-blank').getByRole('button',{name:'添加档案'}).waitFor();
    assert.equal(await p.getByRole('button',{name:'清除本机档案'}).count(),0);
    console.log('PASS native standalone ChatLab JSONL avatars → contact and speaker lists → clear');
    if(process.env.WEPULSE_TEST_SPEECH==='1'){
      // 只在启用简体中文语音包的 Windows 上跑。用系统合成语音，不连接麦克风。
      const source=path.join(profile,'voice.wav');
      execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`
        $ErrorActionPreference='Stop'
        Add-Type -AssemblyName System.Speech
        $s=[System.Speech.Synthesis.SpeechSynthesizer]::new()
        try {
          $s.SelectVoiceByHints('NotSet','NotSet',0,[Globalization.CultureInfo]::GetCultureInfo('zh-CN'))
          $s.SetOutputToWaveFile($env:WE_TEST_VOICE)
          $s.Speak('你好，今天是星期五。明天下午三点开会。')
        } finally { $s.Dispose() }
      `],{windowsHide:true,timeout:20000,env:{...process.env,WE_TEST_VOICE:source}});
      python(`import sys,json,pathlib,zipfile,sqlite3
folder=pathlib.Path(sys.argv[1]).parent
db=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True)
at,=db.execute("SELECT unixepoch(sent_at_utc) FROM msg WHERE server_id='70112'").fetchone()
with zipfile.ZipFile(folder/'voice.zip','w') as z:
 z.writestr('media.json',json.dumps({'chatlab':{'version':'0.0.2'},
  'meta':{'platform':'wechat','ownerId':'sample-a','groupId':'trial@chatroom','name':'交付计划群','type':'group'},
  'messages':[{'platformMessageId':str(70112-i),'sender':'peer','timestamp':at-i,'mediaPath':'voice.wav'} for i in [0,1,2]]}))
 z.write(folder/'voice.wav','voice.wav')`);
      await nav('图片与视频');
      await click(p,'本机媒体档案');await click(p,'添加档案');await click(p,'选择文件并添加');
      pick('添加聊天媒体档案到本机',path.join(profile,'voice.zip'));
      await click(p,'批量转写 3 段');
      await modal.getByLabel('转写第 3 段',{exact:true}).uncheck();
      await modal.getByText('已选 2 段',{exact:true}).waitFor();
      await click(p,'本机转写 2 段');
      await p.waitForFunction(()=>document.querySelectorAll('.arc-voice textarea').length===3&&
        [...document.querySelectorAll('.arc-voice textarea')].every(t=>!t.disabled)&&
        [...document.querySelectorAll('.arc-voice section')].slice(0,2).every(s=>s.querySelector('textarea').value||s.querySelector('[role=alert]')),null,{timeout:210000});
      const errs=await modal.locator('[role=alert]').allTextContents();
      assert.deepEqual(errs,[]);
      const drafts=await modal.locator('textarea').evaluateAll(nodes=>nodes.map(n=>n.value));
      console.log('native synthesized speech results',drafts);
      assert.equal(drafts[2],'');
      for(const draft of drafts.slice(0,2))assert.match(draft,/星期|下午|开会|明天|今天|你好/);
      const corrected='明天下午三点开会，准备周报';
      await modal.getByLabel('核对第 1 段文字').fill(corrected);
      await click(modal,'保存转写');
      await modal.getByText('已保存',{exact:true}).waitFor();
      await p.keyboard.press('Escape');
      const discard=p.getByRole('dialog',{name:'退出语音校对？'});
      await discard.getByText(/还有 1 段文字未保存/).waitFor();
      await p.keyboard.press('Escape');
      await discard.waitFor({state:'hidden'});
      assert.equal(await modal.getByLabel('核对第 2 段文字').inputValue(),drafts[1]);
      await click(modal,'关闭');
      await click(discard,'放弃并关闭');
      await modal.waitFor({state:'hidden'});
      await p.getByLabel('检索档案').fill('准备周报');
      await p.waitForFunction(()=>document.querySelectorAll('.arc-entry').length===1);
      await p.getByText(corrected,{exact:true}).waitFor();
      await click(p,'从档案添加待办');
      assert.equal(await modal.getByLabel('待办标题').inputValue(),corrected);
      await p.keyboard.press('Escape');
      const output=path.join(profile,'voice-output');
      fs.mkdirSync(output);
      await click(p,'导出 1 条');
      await modal.getByLabel('文件格式').selectOption('json');
      await click(p,'选择导出目录');
      pick('选择导出目录',output);
      await modal.waitFor({state:'hidden'});
      python(`import sys,zipfile,json,pathlib
folder=pathlib.Path(sys.argv[1]).parent
file,=(folder/'voice-output').glob('*.zip')
with zipfile.ZipFile(file) as z:
 item,=json.loads(z.read(next(n for n in z.namelist() if n.endswith('.json'))))['items']
 audio,=item['media']
 assert audio['transcription']=='明天下午三点开会，准备周报'
 assert z.read(audio['path'])==(folder/'voice.wav').read_bytes()`);
      console.log('PASS native offline Chinese dictation, batch review, search, task title and original WAV export');
      await click(p,'定位聊天原话');
      const spoken=p.locator('.lb-message[data-focused=true]');
      await spoken.getByText(corrected,{exact:true}).waitFor();
      await spoken.locator('audio').evaluate(el=>{el.muted=true;});
      await click(spoken,'播放语音');
      await p.waitForFunction(()=>document.querySelector('.lb-message[data-focused=true] audio')?.currentTime>0);
      await click(spoken,'暂停语音');
      assert(await spoken.locator('audio').evaluate(el=>el.paused));
      await click(spoken,'查看语音');
      await modal.getByRole('button',{name:'另存附件'}).waitFor();
      await modal.getByRole('button',{name:'播放语音'}).waitFor();
      await p.keyboard.press('Escape');
      await click(spoken,'校对转写');
      await modal.getByRole('button',{name:'播放语音'}).waitFor();
      await modal.getByRole('slider',{name:'播放进度',disabled:false}).waitFor();
      assert(await modal.locator('audio').evaluate(el=>el.duration>0));
      assert.equal(await modal.getByLabel('核对第 1 段文字').inputValue(),corrected);
      const revision=corrected+'和样稿';
      await modal.getByLabel('核对第 1 段文字').fill(revision);
      await click(modal,'保存转写');
      await modal.getByText('已保存',{exact:true}).waitFor();
      await p.keyboard.press('Escape');
      await spoken.getByText(revision,{exact:true}).waitFor();
      if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'chat-voice.png')});
      await spoken.hover();
      await click(spoken,'转为待办');
      assert.equal(await modal.getByLabel('待办标题').inputValue(),revision);
      await p.keyboard.press('Escape');
      console.log('PASS native linked voice → chat correction → updated message and task title');
      await nav('全局搜索');
      await input.fill('周报和样稿');
      const matching=p.locator('.lb-message').filter({has:p.locator('.lb-transcript mark')});
      await matching.locator('mark').filter({hasText:'周报和样稿'}).waitFor();
      assert.equal(await p.locator('.lb-message').count(),1);
      await matching.getByRole('button',{name:'复制转写'}).waitFor();
      assert.equal(await matching.getByRole('button',{name:'复制正文'}).count(),0);
      await menu.selectOption('text');
      await p.getByText('没有找到匹配的消息').waitFor();
      await menu.selectOption('voice');
      await matching.waitFor();
      await p.getByLabel('选择会话',{exact:true}).selectOption('trial-peer');
      await p.getByText('没有找到匹配的消息').waitFor();
      await p.getByLabel('选择会话',{exact:true}).selectOption('trial@chatroom');
      await click(matching,'收藏原话');
      await matching.getByRole('button',{name:'取消收藏'}).waitFor();
      await nav('收藏');
      await input.fill('周报和样稿');
      await matching.waitFor();
      await click(matching,'定位原话');
      await spoken.getByText(revision,{exact:true}).waitFor();
      await click(p,'会话内搜索');
      await input.fill('周报和样稿');
      await matching.waitFor();
      if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'voice-search.png')});
      await click(matching,'校对转写');
      await modal.getByLabel('核对第 1 段文字').fill(corrected);
      await click(modal,'保存转写');
      await modal.getByText('已保存',{exact:true}).waitFor();
      await p.keyboard.press('Escape');
      await p.getByText('没有找到匹配的消息').waitFor();
      await input.fill('准备周报');
      await click(matching,'校对转写');
      await modal.getByLabel('核对第 1 段文字').fill(revision);
      await click(modal,'保存转写');
      await modal.getByText('已保存',{exact:true}).waitFor();
      await p.keyboard.press('Escape');
      await input.fill('周报和样稿');
      await matching.locator('mark').filter({hasText:'周报和样稿'}).waitFor();
      await click(matching,'转为待办');
      assert.equal(await modal.getByLabel('待办标题').inputValue(),revision);
      await click(modal,'加入待办');
      await modal.getByText(revision,{exact:true}).waitFor();
      await p.keyboard.press('Escape');
      await nav('待办清单');
      await p.locator('.lb-task').filter({hasText:revision}).waitFor();
      console.log('PASS native linked transcript: global, type, chat, saved, locate, update and create task');
    }
    await nav('导出中心');await p.locator('.ex-page').waitFor();
    await nav('账号与消息通知');
    const readMute=page=>page.evaluate(async()=>(await window.__TAURI_INTERNALS__.invoke('library_preferences',{})).alerts.mute);
    const savedMute={groupValue:false,notifyMuted:false,pushMuted:false,notifyExceptions:['trial@chatroom'],pushExceptions:['trial-peer']};
    const mutes=p.getByRole('region',{name:'微信免打扰'});
    await mutes.getByText(/识别到 1 个免打扰会话/).waitFor();
    await mutes.getByLabel('选择已在微信设为免打扰的群').selectOption('trial@chatroom');
    await mutes.getByText(/识别到 2 个免打扰会话/).waitFor();
    for(const [channel,name] of [['桌面通知','交付计划群'],['接口推送','项目设计']]){
      const list=mutes.locator('details').filter({hasText:channel+'例外'});
      await list.locator('summary').click();
      await list.getByLabel(name,{exact:true}).check();
      await list.getByText(channel+'例外 · 1').click();
    }
    await click(p,'保存通知设置');
    await p.getByText('新消息通知设置已保存').first().waitFor();
    assert.deepEqual(await readMute(p),savedMute);
    if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'mute-settings.png')});
    await p.locator('.lb-account:not(:disabled)').click();
    await p.getByText('仅第二个账号可见',{exact:true}).first().waitFor();
    assert.equal(await panelPins.count(),0);
    await nav('通讯录');await click(p,'群名单');
    await p.getByText('没有匹配的群名单').waitFor();
    await nav('其他资料');await click(p,'搜索记录');
    await p.getByText('没有匹配的搜索记录').waitFor();
    await nav('收藏');
    await p.getByText('还没有收藏').waitFor();
    await nav('朋友圈');await p.locator('.arc-blank').waitFor();
    await nav('账号与消息通知');
    await mutes.getByText(/还没有可用的免打扰信息/).waitFor();
    assert.equal((await readMute(p)).groupValue,null);
    await p.locator('.lb-account:not(:disabled)').click();
    await nav('收藏');
    await hit.waitFor();
    console.log('PASS native 12000-message query '+elapsed+'ms (including debounce), create, profile isolation and star');
    await nav('账号与消息通知');
    await mutes.getByText('桌面通知例外 · 1').waitFor();
    assert.deepEqual(await readMute(p),savedMute);
    await click(p,'接口与集成');
    const localMode=p.getByRole('button',{name:'仅本机',exact:true});
    await localMode.waitFor();
    assert.equal(await localMode.getAttribute('aria-pressed'),'true');
    await click(p,'局域网设备');
    await p.locator('.lb-network').getByText('刷新地址').waitFor();
    if(await p.getByLabel('对方设备').isVisible()){
      await p.getByLabel('对方设备').fill('127.0.0.1');
      await click(p,'核对局域网访问');
      const review=p.getByRole('dialog',{name:'核对局域网访问'});
      await click(review,'确认并启动 HTTPS');
      await review.getByRole('alert').filter({hasText:'同一网段'}).waitFor();
      await click(review,'返回修改');
      console.log('PASS native LAN rejects loopback peer before binding');
    }else await p.getByText(/未找到可用的内网地址/).waitFor();
    await localMode.click();
    await p.getByText('http://127.0.0.1:5031/api/v1',{exact:true}).waitFor();
    const api=net.createServer();
    api.listen(0,'127.0.0.1');await once(api,'listening');
    const localPort=api.address().port;
    await new Promise(r=>api.close(r));
    await p.getByLabel('本机端口').fill(String(localPort));
    const permissions=p.getByRole('group',{name:'额外权限'});
    assert.equal(await permissions.getByRole('checkbox').count(),5);
    assert.equal(await permissions.getByRole('checkbox',{checked:true}).count(),0);
    await permissions.getByLabel(/微信通讯录/).check();
    await permissions.getByLabel(/图片、视频和语音/).check();
    await permissions.getByText(/MCP 客户端查询媒体时可直接收到图片/).waitFor();
    const remotePermission=permissions.getByLabel(/从指定网站下载/);
    const hostNames=permissions.getByLabel('允许访问的域名');
    await remotePermission.check();
    assert.equal(await hostNames.inputValue(),'');
    await hostNames.fill('127.0.0.1');
    await click(p,'启动本机服务');
    await p.getByRole('alert').filter({hasText:'完整公网域名'}).waitFor();
    await p.getByText('本机服务已关闭',{exact:true}).waitFor();
    await hostNames.fill('CDN.example，cdn.example');
    await p.getByRole('alert').filter({hasText:'完整公网域名'}).waitFor({state:'hidden'});
    if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'media-hosts.png')});
    await click(p,'启动本机服务');
    await p.getByText('正在本机运行',{exact:true}).waitFor();
    await p.getByText(/已授权读取当前账号保存的整份微信通讯录/).waitFor();
    await p.getByText(/已授权读取已选会话的本机头像，下载和打包/).waitFor();
    await p.getByText('允许下载媒体的网站 · cdn.example').waitFor();
    const grants=await p.evaluate(async()=>{
      const s=await window.__TAURI_INTERNALS__.invoke('library_integration',{action:'status'});
      return [s.directory,s.chatMedia,s.archives,s.push,s.mediaHosts];
    });
    assert.deepEqual(grants,[true,true,false,false,['cdn.example']]);
    const origin='http://127.0.0.1:'+localPort;
    // Windows 非阻塞监听器的已接入端不能在下一段请求到达前主动断开。
    const split=net.createConnection(localPort,'127.0.0.1');
    const response=(async()=>{let result='';for await(const bytes of split)result+=bytes;return result;})();
    await once(split,'connect');
    split.write('GET /health HTTP/1.1\r\n');
    await sleep(180);
    split.write('Host: 127.0.0.1:'+localPort+'\r\n\r\n');
    assert.match(await response,/^HTTP\/1\.1 200 OK/);
    console.log('PASS native delayed, split HTTP request');
    assert.equal((await fetch(origin+'/health')).status,200);
    assert.equal((await fetch(origin+'/api/v1/sessions')).status,401);
    await click(p,'停止服务');
    await p.getByText('本机服务已关闭',{exact:true}).waitFor();
    await sleep(250);
    await assert.rejects(fetch(origin+'/health'));
    console.log('PASS native start, unauthenticated read denied, stop closes port');
    assert.equal(await permissions.getByRole('checkbox',{checked:true}).count(),0);
    assert.equal(await remotePermission.isChecked(),false);
    await remotePermission.check();
    assert.equal(await hostNames.inputValue(),'');
    await remotePermission.uncheck();
    await permissions.getByLabel('订阅新消息和撤回事件').check();
    const scopeButton=p.getByRole('button',{name:/订阅范围/});
    await scopeButton.click();
    const scopeDialog=p.getByRole('dialog',{name:'订阅范围'});
    await scopeDialog.getByText(/免打扰名单共 1 个会话/).waitFor();
    await click(p,'仅推送');
    await scopeDialog.getByLabel('筛选订阅会话').fill('交付');
    await scopeDialog.getByLabel('交付计划群',{exact:true}).check();
    await click(p,'保存范围');
    await scopeButton.getByText('仅推送 1 个会话').waitFor();
    await click(p,'启动本机服务');
    await p.getByRole('button',{name:'复制本账号订阅地址'}).waitFor();
    assert.deepEqual(await p.evaluate(async()=>(await window.__TAURI_INTERNALS__.invoke('library_integration',{action:'status'})).mediaHosts),[]);
    console.log('PASS native remote media domain validation, normalization and permission reset on restart');
    const checkScope=()=>p.evaluate(async()=>{
      const result=await window.__TAURI_INTERNALS__.invoke('library_integration',{action:'status'});
      return {push:result.push,filter:result.filter};
    });
    assert.deepEqual(await checkScope(),{push:true,filter:{mode:'only',groups:['trial@chatroom']}});
    await scopeButton.click();
    await click(p,'排除');
    await scopeDialog.getByLabel('交付计划群',{exact:true}).check();
    await click(p,'保存范围');
    await scopeButton.getByText('已排除 1 个会话').waitFor();
    assert.deepEqual(await checkScope(),{push:true,filter:{mode:'except',groups:['trial@chatroom']}});
    await click(p,'停止服务');
    await p.getByText('本机服务已关闭',{exact:true}).waitFor();
    assert.deepEqual(await checkScope(),{push:false,filter:{mode:'except',groups:['trial@chatroom']}});
    console.log('PASS native per-account subscription scope saved, changed during service and retained on stop');
    await require('./model.native.cjs')({p,nav,click,win:second.win,
      voice:process.env.WEPULSE_TEST_SPEECH==='1'?fs.readFileSync(path.join(profile,'voice.wav')):undefined});
    await nav('切换皮肤');
    await picker.locator('[data-sample=ink]').click();
    await click(picker,'深色');
    await p.keyboard.press('Escape');
    const checkInk=async page=>{
      await page.waitForFunction(()=>{
        const d=document.documentElement.dataset;
        return d.skin==='ink'&&d.scheme==='dark'&&d.pale==='false';
      });
      return page.evaluate(()=>document.documentElement.style.getPropertyValue('--sk-base'));
    };
    const savedInk=await checkInk(p);
    assert(savedInk);
    for(const page of [desk,island])assert.equal(await checkInk(page),savedInk);
    await nav('应用锁');
    await p.waitForFunction(()=>document.querySelector('#hello-state')?.textContent &&
      !document.querySelector('#hello-state').textContent.includes('正在检查'));
    const hello = p.getByLabel('同时允许 Windows Hello 解锁');
    const availability = await p.evaluate(async()=>(await window.__TAURI_INTERNALS__.invoke('app_lock',{action:'helloStatus'})).helloStatus);
    assert.ok(['available','absent','setup','policy','busy','unknown'].includes(availability));
    assert.equal(await hello.isChecked(),false);
    if(availability==='available') {
      await hello.check();
      await hello.uncheck();
    } else {
      assert.ok(await hello.isDisabled());
      await click(p,'重新检测');
      await p.waitForFunction(()=>!document.querySelector('#hello-state').textContent.includes('正在检查'));
    }
    console.log('PASS native Windows Hello readiness ('+availability+'), without authenticating');
    if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'hello-status.png')});
    const password=require('node:crypto').randomUUID();
    await p.getByLabel('设置应用密码').fill(password);
    await p.getByLabel('再次输入密码').fill(password);
    await click(p,'启用应用锁');
    await p.getByRole('button',{name:'立即锁定'}).waitFor({timeout:90000});
    const updateHello = value => p.evaluate(async password=>{
      try {
        const state=await window.__TAURI_INTERNALS__.invoke('app_lock',{action:'setHello',password,hello:false});
        return state.enabled && !state.hello;
      } catch(e) { return e.userMessage==='应用密码不正确'?'denied':'unexpected'; }
    },value);
    assert.equal(await updateHello(require('node:crypto').randomUUID()),'denied');
    assert.equal(await updateHello(password),true);
    await click(p,'立即锁定');
    await p.getByText('WePulse 已锁定').waitFor();
    assert.ok(await p.evaluate(async()=>{
      try {await window.__TAURI_INTERNALS__.invoke('app_lock',{action:'helloStatus'});return false;}
      catch {return true;}
    }));
    const blocked=page=>page.evaluate(async()=>{
      const commands=['cfg_get','library_page','library_calendar','todo_list','library_catalog','library_export','library_preferences','library_notice','library_archive','library_media','library_transcribe','library_voice_relay','library_directory','library_avatars','library_table'];
      return Promise.all(commands.map(async cmd=>{
        try{await window.__TAURI_INTERNALS__.invoke(cmd,cmd==='library_calendar'?{groupId:'trial@chatroom',month:'2026-12'}:cmd==='library_directory'?{action:'clear'}:cmd==='library_table'?{request:{dataset:'directory'}}:cmd==='library_archive'?{action:'list',section:'moments'}:cmd==='library_media'?{handle:'test'}:cmd==='library_page'?{query:{}}:cmd==='library_export'?{request:{action:'status'}}:{});return false;}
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
    for(const page of [lock,await third.win('panel'),await third.win('island')])
      assert.equal(await checkInk(page),savedInk);
    console.log('PASS native dark ink palette restored after restart across three windows');
    assert.deepEqual(await readMute(lock),savedMute);
    console.log('PASS native independent mute rules, separate account, push scope and restart');
    const modelSettings=await lock.evaluate(async()=>{
      const cfg=await window.__TAURI_INTERNALS__.invoke('cfg_get');
      return [cfg.advanced.protocol,cfg.advanced.keySource,cfg.privacy.modelNoticeAccepted];
    });
    assert.deepEqual(modelSettings,['gemini','none',false]);
    console.log('PASS native restart keeps prior service credential inactive');
    await lock.locator('.lb-rail').getByRole('button',{name:'其他资料',exact:true}).click();
    await click(lock,'搜索记录');
    await lock.locator('.lb-data tbody').getByText('核对合同',{exact:true}).waitFor();
    await click(lock,'清除搜索记录');await click(lock,'确认清除');
    await lock.getByText('没有匹配的搜索记录').waitFor();
    await lock.locator('.lb-rail').getByRole('button',{name:'收藏',exact:true}).click();
    await lock.locator('.lb-message').filter({hasText:'核对合同日期'}).waitFor();
    await lock.locator('.lb-rail').getByRole('button',{name:'朋友圈',exact:true}).click();
    await lock.locator('.arc-entry').filter({hasText:'合成图片记录'}).waitFor();
    if(process.env.WEPULSE_TEST_SPEECH==='1'){
      await lock.locator('.lb-rail').getByRole('button',{name:'收藏',exact:true}).click();
      await lock.getByLabel('检索正文').fill('周报和样稿');
      await lock.locator('.lb-transcript mark').filter({hasText:'周报和样稿'}).waitFor();
      await lock.locator('.lb-rail').getByRole('button',{name:'图片与视频',exact:true}).click();
      await click(lock,'本机媒体档案');
      await lock.getByText('明天下午三点开会，准备周报和样稿',{exact:true}).waitFor();
      await lock.getByText('明天下午三点核对资料',{exact:true}).waitFor();
      assert.equal(await lock.getByRole('button',{name:'校对转写'}).count(),2);
    }
    console.log('PASS native app lock, IPC guard, restart, unlock and persistence');
    assert.deepEqual(errors,[]);
  }finally{
    await stop();await server.close();
    // WebView2 会在宿主退出后继续刷新用户配置，等浏览器释放目录句柄。
    execFileSync('powershell.exe',['-NoProfile','-Command',`
      $ErrorActionPreference='Stop'
      $end=(Get-Date).AddSeconds(45)
      do {
        Start-Sleep -Milliseconds 800
        $children=Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" |
          Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf($env:WE_TEST_WEBVIEW,[StringComparison]::OrdinalIgnoreCase) -ge 0 }
        if(!$children){break}
      } while ((Get-Date) -lt $end)
      if($children){throw 'WebView2 未退出，保留本次隔离资料'}
    `],{windowsHide:true,timeout:60000,env:{...process.env,WE_TEST_WEBVIEW:path.join(profile,'wv')}});
    const resolved=fs.realpathSync.native(profile);
    if(path.dirname(resolved).toLowerCase()===fs.realpathSync.native(os.tmpdir()).toLowerCase()&&/^wepulse-native-[a-zA-Z0-9]{6}$/.test(path.basename(resolved))){
      await fs.promises.rm(resolved,{recursive:true,force:false,maxRetries:10,retryDelay:250});
      assert(!fs.existsSync(resolved));
      console.log('PASS native temporary profile released');
    }
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
