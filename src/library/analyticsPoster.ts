import {count, describe, duration, mean, pad} from './analyticsTools';
import type {AnalyticsReport} from './analyticsTypes';

export const papers = [
  { name:'朝露', bg:'#eef5ef', horizon:'#fbdfaa', ink:'#153f38', land:'#23675e', haze:'#81b6a2', sun:'#e77a4d', base:'#f7faf4' },
  { name:'晚风', bg:'#fff1e6', horizon:'#f3ced0', ink:'#542947', land:'#984862', haze:'#d08079', sun:'#d44a27', base:'#fff7f1' },
  { name:'夜航', bg:'#101831', horizon:'#414776', ink:'#f4f5ff', land:'#182044', haze:'#6b76ac', sun:'#f9d7a1', base:'#161e3e' },
] as const;

export type PosterData = ReturnType<typeof posterData>;
export function posterData(report:AnalyticsReport, year:string, friend:string, chatTitle?:string) {
  const d=describe(report);
  return { ...d, year, friend, report, chatTitle };
}

type Painter = CanvasRenderingContext2D;
const WIDTH=900, HEIGHT=1230;
const ease=(t:number)=>1-Math.pow(1-Math.max(0,Math.min(1,t)),3);

function landscape(c:Painter, palette: typeof papers[number], t:number) {
  const sky=c.createLinearGradient(0,0,0,810);
  sky.addColorStop(0,palette.bg);
  sky.addColorStop(.74,palette.horizon);
  sky.addColorStop(1,palette.land);
  c.fillStyle=sky;c.fillRect(0,0,WIDTH,810);
  c.save();
  c.beginPath(); c.rect(0,0,WIDTH,810); c.clip();
  c.fillStyle=palette.sun;
  const sunX=678 + 20*Math.sin(t*Math.PI*2);
  const sunY=500 - 98*ease(t*3);
  for(let i=5;i>=0;i--){
    c.globalAlpha=i>0?.065:1;
    c.beginPath();c.arc(sunX,sunY,70+14*i,0,2*Math.PI);c.fill();
  }
  for(let i=0;i<5;i++){
    c.beginPath(); c.moveTo(0,810);
    const y=455+i*72;
    for(let x=0;x<=WIDTH;x+=4){
      const z=x+Math.sin(t*2*Math.PI+i*.8)*15*(i+1);
      c.lineTo(x,y+47*Math.sin(z/170+i*1.4)+12*Math.cos(z/90-i*.82)+7*Math.sin(z/39-i)+2*Math.cos(z/10-i*.8));
    }
    c.lineTo(WIDTH,810);c.closePath();
    c.fillStyle=i<2?palette.haze:palette.land;
    c.globalAlpha=[.38,.72,.57,.85,1][i]??1;
    c.fill();
  }
  c.globalAlpha=.86;
  c.strokeStyle=palette.ink; c.lineWidth=2.4;c.lineCap='round';
  for(let i=0;i<4;i++){
    const x=330+i*53+t*97, y=395-i*18+Math.sin(i+t*6)*12;
    const h=8+Math.sin(i+t*23)*4;
    c.beginPath();c.moveTo(x-14,y-h);c.quadraticCurveTo(x-5,y-h,x,y);
    c.quadraticCurveTo(x+5,y-h,x+14,y-h);c.stroke();
  }
  c.restore();
}

// 绘图时只用汇总数和选定的称呼，不复制原话、群 ID 或联系人列表。
export function paintPoster(canvas: HTMLCanvasElement, data: PosterData, paper: number, phase?: number) {
  if(canvas.width!==WIDTH) canvas.width=WIDTH;
  if(canvas.height!==HEIGHT) canvas.height=HEIGHT;
  const c=canvas.getContext('2d');
  if(!c) throw new Error('无法生成图片，请检查图形支持。');
  const p=papers[paper]??papers[0];
  const animated=phase!==undefined;
  const t=phase??1;
  const {year,friend,total,report,activeDays,longest,months,night,peakHour,privateChats,chatTitle}=data;
  const text=(s:string,x:number,y:number,size:number,weight=500,opacity=1,limit=770)=>{
    c.save();
    c.fillStyle=p.ink; c.globalAlpha=opacity;
    c.font=weight+' '+size+'px "Segoe UI Variable", "Microsoft YaHei UI", sans-serif';
    c.fillText(s,x,y,limit);
    c.restore();
  };
  c.fillStyle=p.base;c.fillRect(0,0,WIDTH,HEIGHT);
  landscape(c,p,t);
  text(chatTitle?'聊天海报':year+'   /   '+(friend?'双人报告':'年度报告'),64,90,29,600,.85);
  text('WePulse',693,90,30,650,.9,150);
  const scene=animated ? Math.min(2,Math.floor(t*3)) : 0;
  const reveal=animated?ease((t*3-scene)*3.1):1;
  c.save();
  c.translate(0,20*(1-reveal));
  const groups=report.people.length-privateChats.length;
  const title=chatTitle || (scene===0?(friend?'我和'+friend:'这一年的对话'):scene===1?'相遇的日子':privateChats.length?'第一句问候':'群聊里的声音');
  text(title,60,185,56,650,reveal,735);
  const headline=scene===0?total:scene===1?activeDays:privateChats.length?report.openedMine:report.memberTotal;
  const copy=scene===0?'条消息':scene===1?'天有联络':privateChats.length?'次我先开口':'位发言成员';
  const n=count(Math.round(headline*reveal));
  c.font='600 104px "Segoe UI Variable", sans-serif';
  const width=Math.min(535,c.measureText(n).width);
  text(n,56,309,104,600,reveal,535);
  text(copy,78+width,304,35,500,reveal,245);
  const range=[privateChats.length && count(privateChats.length)+' 位私聊联系人',groups && count(groups)+' 个群聊'].filter(Boolean).join(' · ');
  const sub=scene===0?(friend||!range?'我发出 '+count(report.sent)+' 条，收到 '+count(report.received)+' 条':range):
    scene===1?'最长连续聊天 '+longest+' 天，凌晨有 '+count(night)+' 条消息':
    !privateChats.length?'群里有 '+count(report.mentions)+' 条消息点名了我':
    report.myWait.count?'每段私聊里，我的首次回复平均用时 '+duration(mean(report.myWait)):
    '对方先开口 '+count(report.openedPeer)+' 次';
  const span=data.days.length===1?data.days[0]:data.days[0]+'  —  '+data.days.at(-1);
  text(chatTitle?span!:sub,66,375,28,500,reveal*.84,550);
  c.restore();
  c.fillStyle=p.base;
  c.fillRect(0,810,WIDTH,HEIGHT-810);
  [
    ['活跃天数',count(activeDays)+' 天'],['最长连续',count(longest)+' 天'],['最活跃时段',pad(peakHour)+':00'],
  ].forEach(([label,value],i)=>{
    text(label!,64+263*i,885,24,500,.7);
    text(value!,64+263*i,950,43,650);
  });
  const values=chatTitle?report.weekdays:months;
  const max=Math.max(...values,1);
  const offset=chatTitle?90:66, step=chatTitle?112:66;
  values.forEach((value,i)=>{
    const h=Math.max(5,(value/max)*108*(animated?ease(t*5-i/values.length):1));
    c.fillStyle=value===max?p.sun:p.ink;
    c.globalAlpha=value===0?.1:value===max?1:.62;
    c.beginPath();c.roundRect(offset+step*i,1118-h,chatTitle?48:38,h,5);c.fill();
    c.globalAlpha=1;
    text(chatTitle?'周'+'一二三四五六日'[i]:String(i+1)+'月',offset+step*i-2,1163,21,500,.66,48);
  });
}

export async function posterPng(canvas:HTMLCanvasElement) {
  const blob = await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('图片未生成，请重试。')),'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

const formats=['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'];
export const videoType = typeof MediaRecorder==='undefined'|| !HTMLCanvasElement.prototype.captureStream
  ? undefined : formats.find(s=>MediaRecorder.isTypeSupported(s));

export async function posterVideo(data:PosterData, paper:number, signal:AbortSignal, progress:(value:number)=>void) {
  if(!videoType) throw new Error('当前 WebView 不支持视频编码，请先保存图片。');
  const canvas=document.createElement('canvas');
  paintPoster(canvas,data,paper,0);
  const stream=canvas.captureStream(30);
  try {
    const recorder=new MediaRecorder(stream,{mimeType:videoType,videoBitsPerSecond:2_000_000});
    const chunks:Blob[]=[];
    await new Promise<void>((resolve,reject)=>{
      let frame = 0;
      const finish=()=>{
        cancelAnimationFrame(frame);
        if(recorder.state!=='inactive') recorder.stop();
      };
      const failure=()=>{ finish();reject(new Error('视频录制失败，请检查系统媒体组件。')); };
      const abort=()=>{finish();reject(new DOMException('已取消','AbortError'));};
      if(signal.aborted){abort();return;}
      signal.addEventListener('abort',abort,{once:true});
      recorder.ondataavailable=(event)=>{if(event.data.size)chunks.push(event.data);};
      recorder.onerror=failure;
      recorder.onstop=()=>{
        signal.removeEventListener('abort',abort);
        if(!chunks.length)reject(new Error('没有收到视频画面，请保持窗口可见后重试。'));
        else resolve();
      };
      recorder.start(1000);
      const start=performance.now();
      const draw=(now:number)=>{
        if(signal.aborted)return;
        const t=Math.max(0,Math.min(1,(now-start)/9000));
        try { paintPoster(canvas,data,paper,t); } catch {failure();return;}
        progress(Math.round(t*100));
        if(t>=1)finish();
        else frame=requestAnimationFrame(draw);
      };
      frame=requestAnimationFrame(draw);
    });
    return new Uint8Array(await new Blob(chunks,{type:'video/webm'}).arrayBuffer());
  } finally {
    stream.getTracks().forEach(track=>track.stop());
  }
}
