// 使用演示档案中的三条记录，核对每次预览与发送所用的附件编号。
const assert=require('node:assert/strict');
const {chromium}=require('playwright');

async function run(){
  const {createServer}=await import('vite');
  const server=await createServer({mode:'mock',server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{
    name:'voice-selection',enforce:'pre',
    resolveId(id,source){
      if(id==='../ipc/client'&&/\/library\/(Archive|VoiceReview)\.tsx$/.test(source))return '\0selection';
    },
    load(id){
      if(id!=='\0selection')return;
      return `import {invokeCmd as original} from '/src/ipc/client.ts';
        export const USE_MOCK=false;
        export async function invokeCmd(cmd,args){
          if(cmd==='library_voice_relay'){
            const {handle,send}=args.request;
            window.events.push([send?'send':'check',handle]);
            if(!send)return {endpoint:'https://example.invalid/v1',model:'demo',ticket:'ticket-'+handle};
            if(!send.consent||send.ticket!=='ticket-'+handle)throw Error('错误授权');
            return {text:'结果 '+handle};
          }
          const result=await original(cmd,args);
          if(cmd==='library_archive'&&args.action==='list'){
            for(const item of result.items)item.media=[{mime:'audio/wav',handle:'clip-'+item.id,size:44}];
          }
          return result;
        }`;
    }
  }]});
  let browser;
  try{
    await server.listen();
    browser=await chromium.launch({channel:'msedge',headless:true});
    const p=await browser.newPage({baseURL:server.resolvedUrls.local[0],viewport:{width:760,height:520}});
    p.setDefaultTimeout(12000);
    await p.addInitScript(()=>{window.events=[];});
    await p.goto('/?win=library&mock=panel');
    const click=name=>p.getByRole('button',{name,exact:true}).first().click();
    await click('图片与视频');await click('本机媒体档案');await click('批量转写 3 段');
    const draft=i=>p.getByLabel('核对第 '+i+' 段文字');
    const pick=i=>p.getByLabel('转写第 '+i+' 段',{exact:true});
    await pick(1).uncheck();
    const dialog=p.getByRole('dialog',{name:'语音转文字'});
    await dialog.evaluate(d=>d.scrollTop=40);
    await click('中转转写');
    await p.getByText('仅发送第 2、3 段').waitFor();
    assert.equal(await dialog.evaluate(d=>d.scrollTop),0);
    await p.keyboard.press('Escape');
    await draft(2).fill('自己写的内容');
    await p.keyboard.press('Control+k');
    await click('中转转写');
    await p.getByText('仅发送第 3 段').waitFor();
    assert(await pick(1).isDisabled());
    await click('确认发送语音');
    await p.waitForFunction(()=>document.querySelectorAll('.arc-voice textarea')[2]?.value==='结果 clip-2');
    assert.equal(await draft(1).inputValue(),'');
    assert.equal(await draft(2).inputValue(),'自己写的内容');
    assert.deepEqual(await p.evaluate(()=>window.events),[
      ['check','clip-1'],['check','clip-2'],['check','clip-2'],['send','clip-2']
    ]);
    console.log('PASS cancel, reselect, manual draft, Ctrl+K and only the third clip sent');
  }finally{await browser?.close();await server.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
