// Edge 合成数据验证标题栏与浮层实际绘制。系统窗口调用由 library.native.cjs 单独验证。
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const path=require('node:path');

async function run(){
  const {createServer}=await import('vite');
  const server=await createServer({mode:'mock',server:{host:'127.0.0.1',port:0,hmr:false}});
  let browser;
  try{
    await server.listen();
    browser=await chromium.launch({channel:'msedge',headless:true});
    const context=await browser.newContext({baseURL:server.resolvedUrls.local[0],viewport:{width:1160,height:742}});
    const p=await context.newPage();
    const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    p.setDefaultTimeout(8500);
    const shot=async name=>{
      if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,'chrome-'+name+'.png')});
    };
    const nav=name=>p.locator('.lb-rail').getByRole('button',{name,exact:true}).click();
    await p.goto('/?win=library&mock=panel');
    await p.getByRole('button',{name:'收起导航'}).click();
    await p.locator('.library-root[data-compact=true]').waitFor();
    await p.getByRole('button',{name:'展开导航'}).click();
    await nav('导出中心');
    const format=p.getByLabel('文件格式');
    await format.waitFor();
    const verifyMenu=async (picker,expectedRows)=>{
      await picker.click();
      await p.waitForFunction(()=>!!document.querySelector('select:open'));
      await p.waitForTimeout(230);
      const result=await picker.evaluate((el,expected)=>{
        const css=getComputedStyle(el,'::picker(select)');
        const rows=Array.from(el.options).map(o=>o.getBoundingClientRect());
        const visible=rows.filter(r=>r.height>=30 && r.left>=0 && r.right<=window.innerWidth && r.top>=0 && r.bottom<=window.innerHeight);
        return [getComputedStyle(el).appearance,css.appearance,css.boxShadow!=='none',
          expected ? visible.length===expected && rows.at(-1).bottom-rows[0].top+12<=parseFloat(css.maxHeight)+1 : visible.length>0,
          getComputedStyle(el.options[el.selectedIndex]).backgroundColor!=='rgba(0, 0, 0, 0)'];
      },expectedRows);
      assert.deepEqual(result,['base-select','base-select',true,true,true]);
    };
    const picker=p.getByRole('dialog',{name:'皮肤与明暗'});
    for(const [mode,label] of [['dark','深色'],['light','浅色']]){
      for(const name of ['glass','paper','board','vinyl','ink','print']){
        await nav('切换皮肤');
        await picker.getByRole('button',{name:label,exact:true}).click();
        await picker.locator('[data-sample='+name+']').click();
        await p.keyboard.press('Escape');
        await p.waitForFunction(([s,m])=>document.documentElement.dataset.skin===s&&document.documentElement.dataset.scheme===m,[name,mode]);
        const bounds=await p.locator('.wp-window-actions button').evaluateAll(els=>els.map(b=>{
          const r=b.getBoundingClientRect();
          return r.height>=28&&r.width>=30&&r.right<=innerWidth&&r.top>=0&&r.bottom<=document.querySelector('.lb-main').getBoundingClientRect().top+1;
        }));
        assert.deepEqual(bounds,[true,true,true]);
        await verifyMenu(format,10);
        await shot(mode+'-'+name);
        await p.keyboard.press('Escape');
        assert.equal(await format.inputValue(),'html');
        await p.getByLabel('时间范围').selectOption('custom');
        await p.getByRole('button',{name:'开始日期',exact:true}).click();
        const dates=p.getByRole('dialog',{name:'开始日期'});
        await dates.locator('.lb-month button:focus').waitFor();
        await p.waitForTimeout(190);
        assert(await dates.evaluate(el=>{
          const r=el.getBoundingClientRect();
          return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&el.scrollWidth<=el.clientWidth+1;
        }),name+' date bounds');
        if(process.env.WEPULSE_DATE_SHOTS)await p.screenshot({path:path.join(process.env.WEPULSE_DATE_SHOTS,'dates-'+mode+'-'+name+'.png')});
        await p.keyboard.press('Escape');
        assert(await p.locator('.lb-date-field').first().evaluate(el=>el===document.activeElement));
        if(process.env.WEPULSE_SCREEN_DIR){
          for(const [area,selector,key] of [['待办清单','.lb-task','main'],['聊天记录','.lb-message','chat']]){
            await nav(area);
            await p.locator(selector).first().waitFor();
            await p.mouse.move(390,21);
            await p.waitForTimeout(350);
            await shot(mode+'-'+name+'-'+key);
            if(key==='chat'){
              await p.getByRole('button',{name:'按日期跳转'}).click();
              await p.locator('.lb-month button:enabled').first().waitFor();
              await p.waitForTimeout(220);
              await shot(mode+'-'+name+'-calendar');
              await p.keyboard.press('Escape');
            }
          }
          await nav('导出中心');
        }
      }
      console.log('PASS six themed title bars, menu surfaces, escape and usable targets',mode);
    }
    await verifyMenu(format);
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('Enter');
    await p.waitForFunction(()=>document.querySelector('.ex-field select')?.value==='xlsx');
    await p.setViewportSize({width:760,height:520});
    await verifyMenu(p.getByLabel('同名文件'));
    await shot('small');
    await p.keyboard.press('Escape');
    await p.getByLabel('时间范围').selectOption('custom');
    const start=p.getByRole('button',{name:'开始日期',exact:true});
    const end=p.getByRole('button',{name:'结束日期',exact:true});
    await start.click();
    const range=p.locator('.lb-date-pop:popover-open');
    await range.getByLabel('手动输入日期').fill('2024-02-29');
    await range.getByRole('button',{name:'2024-02-29'}).focus();
    await p.keyboard.press('ArrowRight');
    await range.locator('[aria-label="2024-03-01"]:focus').waitFor();
    await p.keyboard.press('PageUp');
    await range.locator('[aria-label="2024-02-01"]:focus').waitFor();
    await p.keyboard.press('Enter');
    assert.equal(await start.innerText(),'2024-02-01');
    await end.click();
    await range.getByLabel('手动输入日期').fill('2024-02-29');
    await range.getByRole('button',{name:'确定'}).click();
    await start.click();
    assert(await range.getByRole('button',{name:'下个月'}).isDisabled());
    await range.getByLabel('手动输入日期').fill('2024-03-01');
    assert(await range.getByRole('button',{name:'确定'}).isDisabled());
    assert(await range.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight&&el.scrollHeight<=el.clientHeight+1;
    }));
    await range.getByRole('button',{name:'清除'}).click();
    assert.equal(await start.innerText(),'开始日期');
    console.log('PASS date keyboard, leap day, range limits, clear and compact window');
    await p.getByLabel('时间范围').selectOption('all');
    await p.getByRole('checkbox',{name:'定时导出'}).check();
    const first=p.getByRole('button',{name:'首次执行时间'});
    await first.click();
    await range.getByLabel('手动输入日期').fill('2032-02-29');
    await range.getByLabel('小时').selectOption('08');
    assert.equal(await range.evaluate(el=>el.scrollWidth<=el.clientWidth &&
      el.querySelector('.lb-clock span').offsetHeight<30 &&
      [...el.querySelectorAll('select')].every(s=>s.offsetWidth<=80)),true);
    await verifyMenu(range.getByLabel('分钟'));
    await shot('scheduled-time');
    await p.keyboard.press('Escape');
    await range.getByLabel('分钟').selectOption('07');
    await range.getByRole('button',{name:'确定'}).click();
    assert.equal(await first.innerText(),'2032-02-29 08:07');
    await first.click();
    await range.getByRole('button',{name:'清除'}).click();
    await p.getByText('请选择未来的首次执行时间。').waitFor();
    console.log('PASS scheduled time menu, keyboard dismissal and required date');
    await nav('聊天记录');
    await p.getByRole('button',{name:'按日期跳转'}).click();
    const calendar=p.getByRole('dialog',{name:'聊天日历'});
    const day=calendar.locator('.lb-month button:enabled').first();
    await day.waitFor();
    await p.waitForTimeout(240);
    assert.equal(await calendar.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.left>=0&&r.top>document.querySelector('.wp-windowbar').offsetHeight&&r.right<=innerWidth&&r.bottom<=innerHeight&&el.scrollWidth<=el.clientWidth;
    }),true);
    await shot('calendar-small');
    await day.click();
    await p.locator('.lb-message[data-focused=true]').waitFor();
    await p.getByRole('button',{name:'返回最新'}).click();
    await nav('全局搜索');
    const sessions=p.getByLabel('选择会话',{exact:true});
    await sessions.evaluate(el=>{el.options[1].textContent='特长的合成会话名称'.repeat(10);});
    await verifyMenu(sessions);
    assert.equal(await sessions.evaluate(el=>{
      const r=el.options[1].getBoundingClientRect();
      return r.width<=420 && r.left>=0 && r.right<=innerWidth && r.height>36;
    }),true);
    await p.keyboard.press('Escape');
    await verifyMenu(p.getByLabel('消息类型'));
    await p.keyboard.press('End');
    await p.keyboard.press('Enter');
    assert.equal(await p.getByLabel('消息类型').evaluate(el=>el.selectedIndex===el.options.length-1),true);
    await p.keyboard.press('Control+Shift+h');
    await p.getByText('已隐藏窗口内容').waitFor();
    assert.equal(await p.locator('.wp-windowbar .wp-window-actions button').count(),3);
    await p.keyboard.press('Control+Shift+h');
    await nav('导出中心');
    await p.emulateMedia({forcedColors:'active'});
    assert.equal(await format.evaluate(el=>getComputedStyle(el).appearance),'auto');
    await p.emulateMedia({forcedColors:'none'});
    await p.setViewportSize({width:1050,height:730});
    await p.goto('/?win=settings&mock=panel&section=display');
    await p.locator('.wp-settings').waitFor();
    await p.waitForTimeout(450);
    await shot('settings');
    assert.equal(await p.locator('.wp-window-actions button').count(),3);
    assert.deepEqual(errors,[]);
    console.log('PASS keyboard, small window, calendar jump, privacy and settings');
  } finally {await browser?.close();await server.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
