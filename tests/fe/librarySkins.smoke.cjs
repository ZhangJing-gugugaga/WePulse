// 同一个浏览器上下文中的原有清单和主窗口，共用皮肤偏好与三种真实指针手势。
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const names=['glass','paper','board','vinyl','ink','print'];
const main=async()=>{
  const {createServer}=await import('vite');
  const server=await createServer({mode:'mock',server:{host:'127.0.0.1',port:0,hmr:false}});
  let browser;
  try{
    await server.listen();
    browser=await chromium.launch({channel:'msedge',headless:true});
    const c=await browser.newContext({baseURL:server.resolvedUrls.local[0],viewport:{width:1180,height:768}});
    const errors=[];
    c.on('page',p=>p.on('pageerror',e=>errors.push(String(e))));
    const panel=await c.newPage(),island=await c.newPage(),p=await c.newPage();
    await panel.goto('/?mock=panel&win=panel');
    await island.goto('/?mock=panel&win=island');
    await p.goto('/?win=library&mock=panel');
    p.setDefaultTimeout(13000);
    const nav=name=>p.locator('.lb-rail').getByRole('button',{name,exact:true}).click();
    await nav('待办清单');
    const row=p.locator('.lb-tasks .wp-row').first();
    await row.waitFor();
    const select=async key=>{
      await nav('切换皮肤');
      await p.locator('[data-sample='+key+']').click();
      for(const page of [p,panel,island])await page.waitForFunction(s=>document.documentElement.dataset.skin===s,key);
      await p.keyboard.press('Escape');
      await p.waitForFunction(()=>!document.querySelector('dialog[open]'));
    };
    const gestures=async(method)=>{
      // 由另一个窗口更改偏好，触发实际的 storage 联动。
      await panel.evaluate(method=>{
        const key='wepulse.appearance.v1';
        const pref=JSON.parse(localStorage.getItem(key));
        localStorage.setItem(key,JSON.stringify({...pref,method,hold:360}));
      },method);
      await p.waitForFunction(m=>document.documentElement.dataset.method===m,method);
      const id=await row.getAttribute('data-todo-id');
      const check=row.getByRole('button',{name:'标为完成'});
      const title=row.locator('button.lb-task-title');
      const dimensions=await check.evaluate(button=>{
        const box=button.querySelector('.wp-check-box');
        return [button.offsetWidth,button.offsetHeight,box?.offsetWidth,getComputedStyle(box.querySelector('svg')).visibility];
      });
      assert(dimensions[0]>=24&&dimensions[1]>=24&&dimensions[2]<dimensions[0],'点击区应大于勾选标记');
      assert.equal(dimensions[3],'hidden','未完成时不显示叠加图标');
      if(method==='click'){
        const mark=page=>page.locator('.wp-row .wp-check:not(.wp-check--on) .wp-check-box').first().evaluate(el=>{
          const s=getComputedStyle(el);
          return [s.width,s.height,s.borderRadius,s.borderColor,s.backgroundColor,s.boxShadow];
        });
        await p.waitForTimeout(320);
        assert.deepEqual(await mark(p),await mark(panel),'主窗口完成标记应与清单一致');
      }
      await row.scrollIntoViewIfNeeded();
      await p.evaluate(()=>{
        window.observed={enter:false,leave:false};
        const watch=new MutationObserver(records=>{
          for(const r of records){
            if(r.attributeName==='data-ritual-returning')window.observed.enter=true;
            if(r.attributeName==='data-ritual-holding')window.observed.leave=true;
          }
        });
        watch.observe(document.querySelector('.lb-tasks'),{attributes:true,subtree:true});
        window.endWatch=()=>{watch.disconnect();return window.observed};
      });
      if(method==='click')await check.click();
      if(method==='hold'){
        await check.hover();await p.mouse.down();await p.waitForTimeout(80);await p.mouse.up();
        await p.waitForTimeout(480);
        assert.equal(await row.getAttribute('data-todo-id'),id,'提前松开必须保留待办');
        await check.hover();await p.mouse.down();await p.waitForTimeout(450);await p.mouse.up();
      }
      if(method==='swipe'){
        const r=await title.boundingBox();
        await p.mouse.move(r.x+12,r.y+r.height/2);
        await p.mouse.down();await p.mouse.move(r.x+160,r.y+r.height/2,{steps:9});await p.mouse.up();
      }
      await p.locator('.lb-undo').waitFor();
      await p.waitForFunction(id=>!Array.from(document.querySelectorAll('.lb-tasks .wp-row')).some(r=>r.dataset.todoId===id),id);
      if(method==='click'){
        const titleInput=p.getByRole('textbox',{name:'待办标题'});
        // 一次插入一个完整的编辑事务，避免浏览器把慢速逐字输入拆成两次撤销。
        await titleInput.focus();
        await p.keyboard.insertText('abc');
        assert.equal(await titleInput.inputValue(),'abc');
        await titleInput.press('Control+z');
        assert.equal(await titleInput.inputValue(),'');
        assert.equal(await p.locator('.lb-undo').count(),1);
        await p.locator('.lb-tasks h1').click();
        await p.keyboard.press('Control+z');
        await p.locator('.lb-undo').waitFor({state:'detached',timeout:2200});
      }else await p.getByRole('button',{name:'撤销',exact:true}).click();
      await p.waitForFunction(()=>window.observed.enter && !document.querySelector('#wp-ritual-stage .rt-return-stage'));
      assert.deepEqual(await p.evaluate(()=>window.endWatch()),{enter:true,leave:true});
      const result=await p.evaluate(id=>{
        const rows=[...document.querySelectorAll('.wp-row')].filter(r=>r.dataset.todoId===id);
        return [rows.length,rows[0]?.querySelector('.wp-row-title')?.checkVisibility({checkOpacity:true}),document.querySelectorAll('#wp-ritual-stage .lb-task').length];
      },id);
      assert.deepEqual(result,[1,true,0]);
    };
    for(const key of names){
      await select(key);
      if(key==='glass'){
        await p.waitForFunction(()=>!!document.querySelector('.lb-glass')?.style.getPropertyValue('--floor'));
        // 最后一项饱和度按各窗背后的壁纸采样，每个窗口独立计算。
        const filter=el=>{
          const s=getComputedStyle(el);
          return s.backdropFilter.split(' url(')[0].replace(' saturate('+s.getPropertyValue('--keep').trim()+')','');
        };
        await panel.waitForFunction(()=>!!document.querySelector('.wp-panel')?.style.getPropertyValue('--floor'));
        await p.waitForTimeout(700);
        const glass=await p.locator('.library-root').evaluate(filter);
        assert.match(glass,/blur\(/);
        assert.equal(glass,await panel.locator('.wp-panel').evaluate(filter));
        await p.emulateMedia({forcedColors:'active'});
        await p.locator('.lb-glass').waitFor({state:'detached'});
        assert.equal(await p.locator('.library-root').evaluate(filter),'none');
        await p.emulateMedia({forcedColors:'none'});
        await p.locator('.lb-glass').waitFor();
      }
      if(key==='board'){
        assert(await row.evaluate(el=>getComputedStyle(el).position==='relative'&&getComputedStyle(el,'::after').position==='absolute'));
      }
      for(const method of ['click','hold','swipe'])await gestures(method);
      console.log('PASS',key,'click, hold, cancel, swipe and undo');
      await p.setViewportSize({width:760,height:520});
      const overflow=await p.locator('.lb-rail,.lb-tasks').evaluateAll(els=>els.filter(e=>e.scrollWidth>e.clientWidth+2||(e.matches('.lb-rail')&&e.scrollHeight>e.clientHeight+2)).map(e=>[e.className,e.scrollWidth,e.clientWidth,e.scrollHeight,e.clientHeight]));
      assert.deepEqual(overflow,[],key+' '+JSON.stringify(overflow));
      await p.setViewportSize({width:1180,height:768});
    }
    await p.emulateMedia({reducedMotion:'reduce'});
    const ids=await p.locator('.lb-tasks .wp-row').evaluateAll(rows=>rows.slice(0,2).map(el=>el.dataset.todoId));
    assert.equal(ids.length,2);
    for(const id of ids){
      const item=p.locator('.lb-tasks [data-todo-id="'+id+'"]');
      await item.getByRole('button',{name:'标为完成'}).click();
      await item.waitFor({state:'detached'});
    }
    await p.locator('.lb-undo').getByText(/可撤销 2 项/).waitFor();
    for(const id of ids.reverse()){
      await p.keyboard.press('Control+z');
      await p.locator('.lb-tasks [data-todo-id="'+id+'"]').waitFor();
    }
    await p.locator('.lb-undo').waitFor({state:'detached'});
    assert(!await p.locator('#wp-ritual-stage>*').count());
    await nav('切换皮肤');
    const picker=p.getByRole('dialog',{name:'皮肤与明暗'});
    for(const [mode,label] of [['dark','深色'],['light','浅色']]){
      await picker.getByRole('button',{name:label,exact:true}).click();
      for(const skin of names){
        const swatch=picker.locator('[data-sample='+skin+']');
        const sample=await swatch.locator('i').evaluate(el=>getComputedStyle(el).backgroundColor);
        await swatch.click();
        for(const page of [p,panel,island]){
          await page.waitForFunction(([skin,mode])=>{
            const d=document.documentElement.dataset;
            return d.skin===skin&&d.scheme===mode&&d.pale===String(mode==='light');
          },[skin,mode]);
        }
        const paint=await panel.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--sk-paint').trim());
        assert.equal(sample,'rgb('+paint.split(' ').join(', ')+')',skin+' '+mode+' 预览应使用实际底色');
        if(['paper','board','vinyl'].includes(skin)){
          const bg=el=>getComputedStyle(el).backgroundColor;
          assert.equal(await island.locator('.wp-capsule').evaluate(bg),sample);
          assert.equal(await panel.locator('.wp-panel').evaluate(bg),sample);
        }
      }
    }
    await p.keyboard.press('Escape');
    console.log('PASS six light and dark swatches, shared glass, forced colors and capsule surfaces');
    assert.deepEqual(errors,[]);
    console.log('PASS reduced motion and narrow windows');
  }finally{await browser?.close();await server.close();}
};
main().catch(e=>{console.error(e);process.exitCode=1;});
