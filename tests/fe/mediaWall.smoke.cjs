// Edge 合成资料。Windows 真实窗口和文件另存由 library.native.cjs 核验。
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const path=require('node:path');

async function run(){
  const {createServer}=await import('vite');
  const server=await createServer({mode:'mock',server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
    name:'wall-fixture',enforce:'pre',
    resolveId(id,source){
      if(id==='../ipc/client'&&/\/library\/(Chat|MediaGrid)\.tsx$/.test(source))return '\0wall-fixture';
    },
    load(id){
      if(id!=='\0wall-fixture')return;
      return `
        import {invokeCmd as fallback} from '/src/ipc/client.ts';
        export async function invokeCmd(cmd,args){
          if(cmd==='library_page'&&args.query.category==='media'){
            const start=args.query.before?60:0;
            return {older:!start,newer:!!start,items:window.photos.slice(start,start+60)};
          }
          if(cmd==='library_media'){
            const {handle,messageId}=args;
            window.requests.push([handle,messageId]);
            return window.images[messageId%5];
          }
          return fallback(cmd,args);
        }`;
    }
  }]});
  let browser;
  try{
    await server.listen();
    browser=await chromium.launch({channel:'msedge',headless:true});
    const p=await browser.newPage({baseURL:server.resolvedUrls.local[0],viewport:{width:1140,height:760}});
    const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    p.setDefaultTimeout(9000);
    await p.goto('/?win=library&mock=panel');
    const nav=name=>p.locator('.lb-rail').getByRole('button',{name,exact:true}).click();
    await p.evaluate(async()=>{
      window.requests=[];
      window.images=[];
      const canvas=document.createElement('canvas');
      canvas.width=720;canvas.height=520;
      const ctx=canvas.getContext('2d');
      for(const [i,color] of ['#123c46','#ebad72','#467086','#982e28','#49577c'].entries()){
        ctx.fillStyle=color;ctx.fillRect(0,0,720,520);
        ctx.fillStyle='#fff8d5';ctx.beginPath();ctx.arc(145+100*i,150,62,0,7);ctx.fill();
        for(let j=0;j<3;j++){
          ctx.beginPath();ctx.moveTo(0,520);
          for(let x=0;x<=720;x++)ctx.lineTo(x,285+j*70+50*Math.cos(x/106+i+j));
          ctx.lineTo(720,520);ctx.fillStyle=['#c8d7bc','#5d9392','#173844'][j];ctx.fill();
        }
        window.images.push(await (await new Promise(r=>canvas.toBlob(r))).arrayBuffer());
      }
      window.photos=Array.from({length:62},(_,i)=>({
        id:i+1,groupId:i%2?'g-dev':'g-design',typeCode:3,senderId:'p'+i,
        senderName:i===1?'一位名称特别长的演示用户':'小林',mine:false,starred:i===2,
        text:'[图片]',textDecoded:true,hasTodo:false,isSystem:false,withdrawn:false,
        sentAtLocal:new Date(2026,11,i<5?23:22,19,59-i).toISOString(),
        attachment:i===4?undefined:{entryId:'e'+i,files:[{handle:'img'+(i+1),mime:'image/png',size:i===3?6000000:4096}]}
      }));
    });
    await nav('图片与视频');
    const tiles=p.locator('.wall-tile');
    await tiles.first().locator('img').waitFor();
    assert.equal(await tiles.count(),59);
    assert.equal(await p.locator('.wall-day').count(),2);
    assert.equal(await p.evaluate(()=>window.requests.some(([h])=>h==='img4'||h==='img60')),false);
    const shot=async name=>{
      if(process.env.WEPULSE_SCREEN_DIR)await p.screenshot({path:path.join(process.env.WEPULSE_SCREEN_DIR,name+'.png')});
    };
    for(const [mode,label] of [['light','浅色'],['dark','深色']]){
      for(const skin of ['glass','paper','board','vinyl','ink','print']){
        await nav('切换皮肤');
        const picker=p.getByRole('dialog',{name:'皮肤与明暗'});
        await picker.getByRole('button',{name:label,exact:true}).click();
        await picker.locator('[data-sample='+skin+']').click();
        await p.keyboard.press('Escape');
        await p.waitForFunction(([s,m])=>document.documentElement.dataset.skin===s&&document.documentElement.dataset.scheme===m,[skin,mode]);
        await tiles.nth(1).hover();
        await p.waitForFunction(()=>getComputedStyle(document.querySelectorAll('.wall-tools')[1]).opacity==='1');
        assert(await p.locator('.lb-gallery').evaluate(box=>box.scrollWidth===box.clientWidth));
        assert(await tiles.nth(1).evaluate(el=>{
          const t=el.getBoundingClientRect(),b=el.querySelector('.wall-tools').getBoundingClientRect();
          return b.left>=t.left&&b.right<=t.right&&getComputedStyle(el.querySelector('.wall-tools')).opacity==='1';
        }));
        if(skin==='glass'||skin==='ink')await shot('wall-'+skin+'-'+mode);
      }
    }
    await p.setViewportSize({width:760,height:520});
    await tiles.nth(3).getByRole('button',{name:'查看图片'}).click();
    const modal=p.locator('dialog.arc-wide');
    await modal.locator('img').waitFor();
    assert(await modal.evaluate(el=>el.clientWidth>650));
    await modal.getByRole('button',{name:'查看实际尺寸'}).click();
    assert(await modal.locator('.arc-photo').evaluate(el=>el.scrollTop>0&&el.scrollLeft>0&&el.querySelector('img').clientWidth===720));
    await modal.getByRole('button',{name:'适应窗口'}).press('Enter');
    assert(await modal.locator('.arc-photo').evaluate(el=>el.scrollTop===0&&el.scrollLeft===0&&el.querySelector('img').clientWidth<720));
    await modal.getByRole('button',{name:'查看实际尺寸'}).press('Enter');
    assert(await p.evaluate(()=>window.requests.some(([h])=>h==='img4')));
    await p.keyboard.press('ArrowRight');
    await modal.locator('img').waitFor();
    await modal.getByRole('button',{name:'查看实际尺寸'}).waitFor();
    assert(await modal.evaluate(el=>el.scrollWidth===el.clientWidth&&el.scrollHeight<=el.clientHeight+1));
    await shot('wall-narrow');
    await p.keyboard.press('Escape');
    await tiles.nth(3).locator('button:focus').waitFor();
    await p.getByRole('button',{name:'查看更早的消息'}).click();
    await tiles.nth(60).waitFor();
    assert.equal(await p.locator('.wall-day').count(),2);
    await tiles.nth(58).getByRole('button',{name:'查看图片'}).click();
    await p.keyboard.press('ArrowRight');
    await modal.getByText('媒体预览 · 60 / 61',{exact:true}).waitFor();
    await p.keyboard.press('ArrowRight');
    await modal.getByText('媒体预览 · 61 / 61',{exact:true}).waitFor();
    await modal.locator('img').waitFor();
    assert(await p.evaluate(()=>window.requests.every(([h,id])=>h==='img'+id)&&window.requests.at(-1)[1]===62));
    assert.deepEqual(errors,[]);
    console.log('PASS Edge media wall: 12 skin modes, large file on demand, narrow window, page boundary and source IDs');
  }finally{await browser?.close();await server.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
