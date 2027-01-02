import type { GroupView } from '../ipc/contract';

export const formats = {
  html: ['HTML 网页', '离线阅读，按日期跳转，可回看导出范围内的引用原话'],
  xlsx: ['Excel 表格', '自选列、筛选和统计'],
  txt: ['TXT 纯文本', '便于检索和打印'],
  markdown: ['Markdown', '保留文本层级，适合笔记'],
  json: ['JSON', '按消息保存字段与关联信息'],
  'chatlab-json': ['ChatLab JSON', '单会话交换，含成员和引用关系'],
  'chatlab-jsonl': ['ChatLab JSONL', '逐行保存，适合大体量会话'],
  'arkme-json': ['Arkme JSON', '供兼容 Arkme 的工具读取，保留发送人、消息编号和可见引用'],
  sql: ['SQL 脚本', '可导入 SQLite 的 messages 表'],
  weclone: ['WeClone CSV', '每个会话单独建目录，公式开头的单元格加单引号'],
} as const;
export const columns = {time:'发送时间',name:'发送人',sender:'发送人 ID',mine:'是否本人',type:'消息类型',content:'消息内容',id:'消息 ID',replyTo:'回复消息 ID'};
export const categories:Record<number,string> = {
  0:'文本',1:'图片',2:'语音',3:'视频',4:'文件',5:'表情',7:'链接',8:'位置',20:'红包',21:'转账',
  22:'拍一拍',23:'通话',24:'分享',25:'引用回复',26:'合并转发',27:'名片',80:'系统消息',99:'其他',
};
export const periods:Record<number,string> = {1:'每小时',6:'每 6 小时',12:'每 12 小时',24:'每天',168:'每周'};
export const defaultMediaTypes=[1,2,3,5];
export const attachmentNames:Record<number,string>={1:'图片',2:'语音',3:'视频',4:'PDF 和 TXT',5:'表情',6:'办公文档'};
export interface Options {
  groups: string[];
  format: keyof typeof formats;
  mode: 'copy'|'overwrite'|'incremental';
  layout: 'fixed'|'job';
  names: 'display'|'remark'|'roomName'|'nickname'|'id'|'anonymous';
  types: number[];
  days?: number;
  from?: string;
  to?: string;
  columns: string[];
  linkedTodos: boolean;
  includeMedia?: boolean;
  mediaTypes?: number[];
  includeTranscripts?: boolean;
  includeAvatars?: boolean;
}

export function includedAttachments(options:Options){
  if(!options.includeMedia||!canPackMedia(options))return '';
  const types=options.mediaTypes??defaultMediaTypes;
  return types.map(k=>k===2&&options.includeTranscripts!==false?'语音及转写':attachmentNames[k]).join('、');
}

export interface Report {
  id:string; at:string; scheduled:boolean; format:Options['format'];
  subject?:string; document?:string;
  total:number; processed:number; rows:number; written:number; unchanged:number;
  attachments?:number|null;
  canceled:boolean; folder:string; files:string[]; errors:string[];
}
interface Plan {id:string; spec:{options:Options; folder:string}; hours:number; next:number}
export interface ExportStatus {
  folder:string|null;
  schedules:Plan[];
  history:Report[];
  running:Report|null;
}
export type Stats = Record<string,{ total:number; categories:Record<number,number>; last:string|null }>;
export type ExportRequest =
  | {action:'pickFolder'|'status'}
  | {action:'stats';groups:string[];options:Options}
  | {action:'start';options:Options}
  | {action:'schedule';options:Options;hours:number;first:number}
  | {action:'delete'|'run'|'cancel'|'open';id:string};

export function eligibleGroups(groups:GroupView[]){
  return groups.filter(g=>g.selected && !g.paused && g.policy!=='paused' && g.policy!=='intelOnly');
}

export function initialOptions(group?:string):Options {
  return {groups:group?[group]:[], format:'html',mode:'copy',layout:'fixed',names:'display',types:[],
    columns:['time','name','type','content'],linkedTodos:false,includeMedia:false};
}

export function canExportAvatars(options:Options){
  return options.names!=='anonymous'&&['html','chatlab-json','chatlab-jsonl'].includes(options.format);
}
export function canPackMedia(options:Options){
  return options.names!=='anonymous' && !['weclone','sql','xlsx'].includes(options.format);
}

export function effectiveOptions(options:Options, available:GroupView[]):Options {
  const allowed=new Set(eligibleGroups(available).map(g=>g.id));
  const groups=options.groups.filter(id=>allowed.has(id));
  const linkedTodos=options.linkedTodos && options.names!=='anonymous' &&
    !['weclone','chatlab-json','chatlab-jsonl','arkme-json'].includes(options.format);
  const includeMedia=!!options.includeMedia && canPackMedia(options);
  return {...options,groups,linkedTodos,includeMedia,includeAvatars:!!options.includeAvatars&&canExportAvatars(options),mode:options.layout==='job'?'copy':options.mode};
}

// 仅供 mockInvoke 使用。演示状态保存在页面内存中，不调用本机文件接口。
const demo:ExportStatus = {folder:null,history:[],schedules:[],running:null};
function demoStats(groups:string[],options:Options):Stats {
  return Object.fromEntries(groups.map(id=>{
    const breakdown:Record<number,number>={0:28+id.length,1:3,4:2,25:5};
    const counts=Object.entries(breakdown).filter(([k])=>!options.types.length||options.types.includes(Number(k)));
    return [id,{total:counts.reduce((n,[,v])=>n+v,0),categories:Object.fromEntries(counts),last:new Date().toISOString()}];
  }));
}

export function exportMock(request:ExportRequest) {
  if(request.action==='stats') return demoStats(request.groups,request.options);
  switch(request.action){
    case 'pickFolder': demo.folder='演示目录 / WePulse'; break;
    case 'schedule':
      demo.schedules.push({id:crypto.randomUUID(),hours:request.hours,next:request.first,
        spec:{options:request.options,folder:demo.folder??''}});
      break;
    case 'delete': demo.schedules=demo.schedules.filter(p=>p.id!==request.id);break;
    case 'cancel':
      if(demo.running?.id===request.id){
        demo.history.unshift({...demo.running,canceled:true});
        demo.running=null;
      }
      break;
    case 'start': case 'run': {
      const spec=request.action==='start'?{options:request.options,folder:demo.folder}
        :demo.schedules.find(p=>p.id===request.id)?.spec;
      if(!spec || !spec.folder || demo.running) break;
      const {options,folder}=spec;
      const id=crypto.randomUUID(),total=options.groups.length;
      const rows=Object.values(demoStats(options.groups,options)).reduce((sum,s)=>sum+s.total,0);
      demo.running={id,at:new Date().toISOString(),scheduled:request.action==='run',format:options.format,
        total,processed:0,rows:0,written:0,unchanged:0,canceled:false,folder,files:[],errors:[]};
      setTimeout(()=>{
        if(demo.running?.id!==id) return;
        demo.history.unshift({...demo.running,processed:total,written:total,rows});
        demo.running=null;
      },1500);
      break;
    }
  }
  return structuredClone(demo);
}
