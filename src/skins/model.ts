/** 复用 WePulse.html 的配色、材质和运动参数。只保存外观，不存任务数据。 */
export const skins = {
  glass: {name:'透光玻璃', base:16, height:48, tones:['烟晶','浅青'], colors:[['#071f2a','#94ffe4'],['#c6eee9','#00382f']],
    surface:'玻璃', styles:['通透','柔雾','切面'], density:'不透明度', motion:'碎片飞散', steps:['微裂','散落','迸开'], hint:'按住 Alt 暂看时间与来源'},
  paper: {name:'纸质书签', base:18, height:51, tones:['原浆','牛皮'], colors:[['#f9f1dc','#a33a24'],['#29251f','#ffc181']],
    surface:'内页', styles:['横线','方格','点阵'], density:'纸纹浓度', motion:'纸张厚度', steps:['薄笺','书纸','厚卡'], hint:'点书签切换视图'},
  board: {name:'机械翻牌', base:16, height:47, tones:['炭黑','铝灰'], colors:[['#1d2023','#ffbf3b'],['#d5d4c8','#873004']],
    surface:'机壳', styles:['磨砂','拉丝','烤漆'], density:'金属反光', motion:'翻牌节拍', steps:['齐翻','连翻','逐格'], hint:'方向键换行'},
  vinyl: {name:'黑胶唱片', base:16, height:45, tones:['蜜桃','波尔多'], colors:[['#f3d2bd','#972c26'],['#321e26','#ffac77']],
    surface:'唱标', styles:['条纹','同心','半月'], density:'封套纹理', motion:'转速 · RPM', steps:['33⅓','45','78'], hint:'在唱盘上滚动选曲，点击打开'},
  ink: {name:'山水手卷', base:18, height:54, tones:['雨青','夜泊'], colors:[['#eef1e9','#a52d1d'],['#122b32','#ffaf8a']],
    surface:'山景', styles:['左岸','右岸','空山'], density:'山色浓淡', motion:'墨迹晕染', steps:['干笔','润墨','泼墨'], hint:'少条短标题自动竖排，滚轮可横翻'},
  print: {name:'套色海报', base:17, height:80, tones:['群青','明黄'], colors:[['#fff3cc','#2337b9'],['#14227c','#ffdc68']],
    surface:'网版', styles:['圆点','斜线','棋格'], density:'网点墨量', motion:'分色方向', steps:['横向','斜向','纵向'], hint:'宽窗自动双栏，方向键跨栏'}
} as const;

export type Skin = keyof typeof skins;
export const names = Object.keys(skins) as Skin[];
export const windows = {panel:'待办清单', island:'灵动岛', note:'桌面便签', settings:'设置'};
export type Surface = keyof typeof windows;
export type Method = 'hold' | 'swipe' | 'click';

export function defaults(skin:Skin) {
  return {
    tone:0, colors:skins[skin].colors.map(([base, accent])=>({base:String(base), accent:String(accent)})),
    style:0, motion:1, density:skin==='glass'?38:100, light:77, guard:true,
    ribbon:'#ab4329', pen:4, gap:3, label:'#ff7049', sun:30, horizontal:false,
    red:'#ee4729', offset:5, height:skins[skin].height as number
  };
}
export type Look = ReturnType<typeof defaults>;
type Profile = Partial<Record<Surface,Look>>;
export interface Preferences {
  skin:Skin;
  profiles:Partial<Record<Skin,Profile>>;
  linked:boolean;
  size:number;
  method:Method;
  hold:number;
  detailed:boolean;
}
export const initial: Preferences = {skin:'glass', profiles:{}, linked:true, size:0, method:'hold', hold:650, detailed:false};
export function getLook(p:Preferences, target:Surface) {
  const profile=p.profiles[p.skin];
  return profile?.[p.linked?'panel':target] ?? profile?.panel ?? defaults(p.skin);
}

export function editLook(p:Preferences, target:Surface, patch:Partial<Look>):Preferences {
  const next={...getLook(p,target), ...patch};
  const profile=p.linked?{panel:next}:{...p.profiles[p.skin], [target]:next};
  return {...p, profiles:{...p.profiles, [p.skin]:profile}};
}

export function linkWindows(p:Preferences, linked:boolean):Preferences {
  // 解除联动时复制快照，之后改清单也不会污染其它窗口。
  const profiles:Preferences['profiles']={};
  for (const skin of names) {
    const panel=getLook({...p,skin},'panel');
    profiles[skin]=linked?{panel}:{panel,island:panel,note:panel,settings:panel};
  }
  return {...p, linked, profiles};
}

export function readPrefs(raw:string|null):Preferences {
  if (!raw) return initial;
  try {
    const data=JSON.parse(raw);
    if (!names.includes(data.skin)) return initial;
    const p:Preferences={...initial,skin:data.skin, profiles:{}, linked:data.linked!==false, detailed:data.detailed===true};
    if (['click','swipe','hold'].includes(data.method)) p.method=data.method;
    if (Number.isInteger(data.size) && data.size>=-1 && data.size<=6) p.size=data.size;
    if (Number.isInteger(data.hold) && data.hold>=350 && data.hold<=1200) p.hold=data.hold;
    for(const skin of names) {
      for(const target of Object.keys(windows) as Surface[]) {
        const saved=data.profiles?.[skin]?.[target];
        if(!saved) continue;
        const look=defaults(skin);
        for(const [key,value] of Object.entries(look)) {
          const v=saved[key];
          if(typeof value==='number' && Number.isInteger(v) && v>=0 && v<=100) {
            if ((key==='tone' && v>1) || (['style','motion'].includes(key) && v>2)) continue;
            Object.assign(look,{[key]:v});
          }
          if(typeof value==='boolean' && typeof v==='boolean') Object.assign(look,{[key]:v});
          if(typeof value==='string' && isColor(v)) Object.assign(look,{[key]:v});
        }
        look.colors.forEach((pair,i)=>{
          for(const key of ['base','accent'] as const) {
            const color=saved.colors?.[i]?.[key];
            if(isColor(color)) pair[key]=color;
          }
        });
        (p.profiles[skin]??={})[target]=look;
      }
    }
    return p;
  } catch {return initial;}
}

const isColor=(v:unknown):v is string=>typeof v==='string' && /^#[a-f0-9]{6}$/i.test(v);
const rgb=(hex:string)=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
const toLin=(v:number)=>{const x=v/255;return x<=0.04045?x/12.92:((x+0.055)/1.055)**2.4};
const fromLin=(x:number)=>{const c=Math.max(0,Math.min(1,x));return Math.round((c<=0.0031308?12.92*c:1.055*c**(1/2.4)-0.055)*255)};
function hexToOklch(hex:string):[number,number,number]{
  const [r,g,b]=rgb(hex).map(toLin) as [number,number,number];
  const l=Math.cbrt(0.4122214708*r+0.5363325363*g+0.0514459929*b);
  const m=Math.cbrt(0.2119034982*r+0.6806995451*g+0.1073969566*b);
  const s=Math.cbrt(0.0883024619*r+0.2817188376*g+0.6299787005*b);
  const L=0.2104542553*l+0.7936177850*m-0.0040720468*s;
  const A=1.9779984951*l-2.4285922050*m+0.4505937099*s;
  const B=0.0259040371*l+0.7827717662*m-0.8086757660*s;
  return [L,Math.hypot(A,B),Math.atan2(B,A)];
}
function oklchToHex(L:number,C:number,H:number):string{
  const a=C*Math.cos(H), b=C*Math.sin(H);
  const l_=(L+0.3963377774*a+0.2158037573*b)**3;
  const m_=(L-0.1055613458*a-0.0638541728*b)**3;
  const s_=(L-0.0894841775*a-1.2914855480*b)**3;
  const r=+4.0767416621*l_-3.3077115913*m_+0.2309699292*s_;
  const g=-1.2684380046*l_+2.6097574011*m_-0.3413193965*s_;
  const bl=-0.0041960863*l_-0.7034186147*m_+1.7076147010*s_;
  return '#'+[r,g,bl].map(v=>fromLin(v).toString(16).padStart(2,'0')).join('');
}
export function luminance(hex:string) {
  return rgb(hex).reduce((sum,v,i)=>sum+[.2126,.7152,.0722][i]!*toLin(v),0);
}
export function contrastRatio(a:string,b:string){
  const la=luminance(a),lb=luminance(b);
  return (Math.max(la,lb)+.05)/(Math.min(la,lb)+.05);
}
export function readable(base:string, color:string, minRatio=4.5) {
  if(contrastRatio(base,color)>=minRatio) return color;
  const l=luminance(base), lighter=l<=.179;
  const [L0,C0,H]=hexToOklch(color);
  const targetL=lighter?0.98:0.14;
  for(let step=1;step<=24;step++){
    const t=step/24;
    const L=L0+(targetL-L0)*t;
    const C=C0*(1-t*0.35);
    const candidate=oklchToHex(L,C,H);
    if(contrastRatio(base,candidate)>=minRatio) return candidate;
  }
  return lighter?'#ffffff':'#000000';
}
