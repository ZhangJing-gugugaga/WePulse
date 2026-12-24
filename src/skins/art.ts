// 原型的种子纸纤维和山水画，按需绘制，每个窗口只生成一次。
let paper:string, mountains:string, mountainsDark:string;
export function texture(){return paper??=grain()}
export function scenery(){return mountains??=landscape(false)}
export function sceneryDark(){return mountainsDark??=landscape(true)}

function seeded(n:number){
 return ()=>((n=Math.imul(n,1664525)+1013904223>>>0)/4294967296)
}
function grain(){
 const c=document.createElement('canvas'),a=c.getContext('2d')!,random=seeded(305);
 c.width=c.height=360;
 const pixels=a.createImageData(360,360);
 for(let i=0;i<pixels.data.length;i+=4){
  const v=random()<.49?34:255;
  pixels.data.set([v,v,v,random()*12],i)
 }
 a.putImageData(pixels,0,0);
 for(let i=0;i<630;i++){
  const x=random()*360,y=random()*360;
  a.strokeStyle=random()>.51?'#fffefa26':'#76451b0f';a.lineWidth=.2+random()*1.3;
  a.beginPath();a.moveTo(x,y);a.quadraticCurveTo(x+random()*4,y+random()*5,x+random()*22-10,y+random()*16-6);a.stroke()
 }
 return 'url('+c.toDataURL()+')'
}
function landscape(night=false){
 const c=document.createElement('canvas'),a=c.getContext('2d')!,random=seeded(77);
 c.width=1280;c.height=420;
 function ink(color:string|CanvasGradient,points:number[][]){
  a.fillStyle=color;a.beginPath();points.forEach(([x,y])=>a.lineTo(x!,y!));a.fill()
 }
 const rgbTop=night?'148,196,198':'25,59,61';
 const rgbBot=night?'74,126,132':'40,81,77';
 const treeCol=night?'rgba(166,214,212,0.22)':'#183e3d46';
 const boatCol=night?'#9ec4c4':'#253532';
 const sailCol=night?'#bcd7d5':'#333c33';
 for(let m=0;m<5;m++){
  const start=m%2?1280:0,dir=m%2?-1:1;
  const points=[[start,420]],len=1300-m*224;
  let noise=0;
  const wash=a.createLinearGradient(0,m*68,0,420);
  wash.addColorStop(0,`rgba(${rgbTop},${night?(.08+m*.065):(.21+m*.15)})`);
  wash.addColorStop(1,`rgba(${rgbBot},${night?(.01+m*.03):(.01+m*.075)})`);
  for(let i=0;i<len;i+=2){
   noise=noise*.94+(random()-.5)*8;
   const x=start+dir*i,y=96+m*43+i/len*147+Math.sin(i*.014+m*8)*47+Math.sin(i*.037+m*2)*14+noise;
   points.push([x,y]);
   if(m>1&&random()>.48){
    const h=random()*16*(m-1);
    for(let j=0;j<4;j++)ink(treeCol,[[x,y-h+j*h/5],[x-h*(j+1)*.041,y-h+(j+2)*h/5],[x+h*(j+1)*.045,y-h+(j+2)*h/5]])
   }
   a.fillStyle=`rgba(${rgbTop},${random()*(night?.04:.066)})`;
   a.fillRect(x,y,2,random()*76)
  }
  points.push([start+dir*len,420]);ink(wash,points)
 }
 for(let i=0;i<125;i++){
  a.fillStyle=`rgba(${rgbTop},${random()*(night?.11:.19)})`;a.fillRect(280+random()*780,324+random()*95,random()*95,1.3)
 }
 ink(boatCol,[[703,359],[770,359],[758,365],[716,365]]);
 ink(sailCol,[[731,358],[746,348],[755,358]]);
 a.strokeStyle=boatCol;a.lineWidth=2;a.beginPath();a.moveTo(723,351);a.lineTo(716,380);a.stroke();
 a.beginPath();a.arc(724,342,3.4,0,7);a.fillStyle=boatCol;a.fill();a.fillRect(721,345,5,15);
 for(const [x,y,d] of [[594,165,17],[544,133,13],[506,164,8],[630,111,9]] as const){
  a.beginPath();a.moveTo(x-d,y-7);a.quadraticCurveTo(x-7,y-8,x,y);a.quadraticCurveTo(x+4,y-10,x+d,y-13);a.stroke()
 }
 return 'url('+c.toDataURL()+')'
}
