import type { LibraryMessage, LibraryPage } from '../ipc/contract';

export const categories = {
  all: '全部类型', text: '文字', photo: '图片', video: '视频', voice: '语音', file: '文件',
  link: '链接', emoji: '表情', forward: '合并转发', place: '位置与名片', applet: '小程序',
  payment: '转账与红包', call: '通话', withdrawn: '撤回记录',
};

export type LibraryArea = 'chats'|'search'|'tasks'|'contacts'|'saved'|'media'|'records'|'analytics'|'report'|'assistant'|'export'|'security'|'profiles'|'integration'|'moments'|'favorites'|'files';

export function mergeMessages(prev: LibraryPage, next: LibraryPage, side: 'before'|'after'): LibraryPage {
  const ids = new Set(next.items.map(m=>m.id));
  const kept = prev.items.filter(m=>!ids.has(m.id));
  return side === 'before'
    ? { ...next, items: [...kept,...next.items], newer: prev.newer }
    : { ...next, items: [...next.items,...kept], older: prev.older };
}

export function localStamp(iso?: string|null, short=false) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.valueOf())) return '';
  const now = new Date();
  const hhmm = d.toLocaleTimeString('zh-CN', { hour:'2-digit', minute:'2-digit', hour12:false });
  if (now.toDateString()===d.toDateString()) return hhmm;
  const date=(now.getFullYear()!==d.getFullYear()?d.getFullYear()+'/':'')+(d.getMonth()+1)+'/'+d.getDate();
  return short ? date : date+' '+hhmm;
}

export function messageTitle(m:LibraryMessage) {
  if (m.withdrawn) return '消息已撤回';
  if (m.textDecoded && m.text.trim()) return m.text;
  const names:Record<number,string>={3:'图片',34:'语音',42:'名片',43:'视频',47:'表情',48:'位置',49:'分享',50:'通话',62:'短视频'};
  return (names[m.typeCode]??'消息')+' · 暂无正文';
}

export function voiceTitle(message:LibraryMessage, keyword:string) {
  if(message.withdrawn||message.typeCode!==34)return;
  const files=message.attachment?.files.filter(f=>f.mime.startsWith('audio/')&&f.transcript);
  const needle=keyword.trim().toLowerCase();
  return (files?.find(f=>f.transcript?.toLowerCase().includes(needle))??files?.[0])?.transcript;
}

export function filterRange(start:string,end:string) {
  return {
    from:start ? start+'T00:00:00':undefined, to:end ? end+'T23:59:59':undefined,
  };
}

export const readableError=(e:unknown):string=>{
  const err = e as {userMessage?:string;nextAction?:string};
  return err?.userMessage ? [err.userMessage,err.nextAction].filter(Boolean).join('，') : '暂时无法读取，请重试';
};
