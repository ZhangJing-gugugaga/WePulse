import type { AnalyticsQuery, AnalyticsReport, ResponseTime, TimelineItem } from './analyticsTypes';

export type Period = 'today' | 'week' | '7' | '30' | 'year' | 'all' | 'custom';
export type Filter = 'all' | 'session' | 'mention' | 'unanswered' | 'outgoing' | 'direct' | 'broadcast';
export const count = (value: number) => value.toLocaleString('zh-CN');
export const pad = (n:number) => String(n).padStart(2,'0');
export function dateKey(d:Date) {
  return [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-');
}
export function stamp(seconds: number, brief = false) {
  const d = new Date(seconds * 1000);
  return (brief ? dateKey(d).slice(5) : dateKey(d)) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
export function mean(time: ResponseTime) { return time.count ? Math.round(time.seconds / time.count) : null; }
export function duration(seconds: number | null) {
  if(seconds === null) return '暂无';
  if(seconds < 1) return '不到 1 秒';
  if(seconds < 60) return seconds+' 秒';
  return Math.floor(seconds/60)+' 分'+(seconds%60 ? ' '+seconds%60+' 秒' : '');
}
export function weekStart(date: Date) {
  const d = new Date(date);
  d.setDate(d.getDate() - (d.getDay() + 6) % 7);
  return dateKey(d);
}

export function currentPeriod(period: Period, date = new Date()): Pick<AnalyticsQuery,'from'|'to'> {
  const to = dateKey(date);
  if (period === 'all' || period === 'custom') return {};
  if (period === 'today') return {from:to,to};
  if (period === 'year') return {from:date.getFullYear()+'-01-01',to};
  if (period === 'week') return {from:weekStart(date),to};
  const d = new Date(date);
  d.setDate(d.getDate() - Number(period) + 1);
  return {from: dateKey(d), to};
}

export function chatStreak(days: string[]) {
  let length = 0, n = 0, last = Number.NaN, start = '', end = '', since = '';
  for (const day of Array.from(new Set(days)).sort()) {
    const now = Date.parse(day);
    n = now - last === 86400000 ? n+1 : 1;
    if(n===1) since = day;
    if(n>length) {length=n; start=since; end=day;}
    last = now;
  }
  return {length,start,end};
}

export function longestRun(days: string[]) {
  return chatStreak(days).length;
}

// 用 UTC 仅作自然日加减，输入的日期已经按本地时区归档。
export function activity(days: Record<string, number>, from?: string, to?: string) {
  const dates = Object.keys(days).sort();
  const start = from || dates[0], end = to || dates.at(-1);
  if (!start || !end || end < start) return { unit: '日', labels: [], values: [] };
  const length = (Date.parse(end) - Date.parse(start)) / 86400000 + 1;
  const unit = length <= 45 ? '日' : length <= 365 * 4 ? '月' : '年';
  const size = unit === '日' ? 10 : unit === '月' ? 7 : 4;
  const totals = new Map<string, number>();
  for (const date of dates) {
    if (date < start || date > end) continue;
    const key = date.slice(0, size);
    totals.set(key, (totals.get(key) ?? 0) + (days[date] ?? 0));
  }
  const labels: string[] = [];
  const d = new Date(start);
  if (unit !== '日') d.setUTCDate(1);
  if (unit === '年') d.setUTCMonth(0);
  while (d.getTime() <= Date.parse(end)) {
    labels.push(d.toISOString().slice(0, size));
    if (unit === '日') d.setUTCDate(d.getUTCDate()+1);
    else if (unit === '月') d.setUTCMonth(d.getUTCMonth()+1);
    else d.setUTCFullYear(d.getUTCFullYear()+1);
  }
  return {unit, labels, values:labels.map(day => totals.get(day) ?? 0)};
}

export function describe(report: AnalyticsReport) {
  const total = report.sent + report.received + report.unknown;
  const days = Object.keys(report.days).sort();
  const peakDay = days.reduce((best,day) => (report.days[day] ?? 0) > (report.days[best] ?? 0) ? day : best,'');
  const months = Array<number>(12).fill(0);
  for(const day of days) {
    const m = Number(day.slice(5,7)) - 1;
    months[m] = (months[m] ?? 0) + (report.days[day] ?? 0);
  }
  const peakHour = report.hours.indexOf(Math.max(...report.hours));
  const activeDays = days.length;
  const privateChats = report.people.filter(p=>!p.isGroup);
  const inbound = privateChats.filter(p=>p.received);
  const awaiting = inbound.filter(p=>!p.sent).sort((a,b)=>b.lastAt-a.lastAt);
  const waiting = privateChats.filter(p=>p.sent && !p.received).sort((a,b)=>b.lastAt-a.lastAt);
  const replyRate = inbound.length ? Math.round((inbound.length - awaiting.length) * 100 / inbound.length) : null;
  const sessions = report.openedMine+report.openedPeer;
  const mentions = report.mentions+report.mentionAll;
  const night = report.hours.slice(0,6).reduce((a,b)=>a+b,0);
  const first = report.people.reduce<typeof report.people[number] | null>((a,b)=>!a || a.firstAt>b.firstAt?b:a,null);
  const last = report.people.reduce<typeof report.people[number] | null>((a,b)=>!a || a.lastAt<b.lastAt?b:a,null);
  const streak = chatStreak(days);
  return { total, days, peakDay, months, peakHour, activeDays, privateChats, awaiting, waiting, sessions, mentions,
    replyRate, night, first, last, streak, longest: streak.length };
}

export function timelineFilter(entries: TimelineItem[], filter: Filter, keyword: string) {
  const match = keyword.trim().toLocaleLowerCase();
  return entries.filter(row => {
    if (filter === 'mention' && row.kind === 'session') return false;
    if (filter === 'session' && row.kind !== 'session') return false;
    if (filter === 'unanswered' && !(row.kind === 'session' && row.received && !row.sent)) return false;
    if (filter === 'outgoing' && !(row.kind === 'session' && row.sent && !row.received)) return false;
    if (filter === 'direct' && row.kind !== 'mention') return false;
    if (filter === 'broadcast' && row.kind !== 'mentionAll') return false;
    return !match || [row.name,row.sender,row.excerpt].some(v=>v.toLocaleLowerCase().includes(match));
  });
}

type Cell = string | number;
export function timelineRows(rows: TimelineItem[]): Cell[][] {
  return [['类型','开始','结束','会话','发言人','收到','发出','发起方','我回复秒数','对方回复秒数','开场或点名片段'],
    ...rows.map(r => [
      r.kind === 'session' ? '私聊' : r.kind === 'mention' ? '@我' : '@所有人', stamp(r.at),
      r.kind === 'session' ? stamp(r.end) : '', r.name,r.sender,r.received,r.sent,
      r.mine ? '我' : '对方',r.myWait??'',r.peerWait??'',r.excerpt,
    ]),
  ];
}

export function csvText(rows: Cell[][]) {
  return '\uFEFF' + rows.map(row=>row.map(v=>{
    const s = typeof v === 'string' && /^\s*[=+@-]/.test(v) ? "'"+v : String(v);
    return '"'+s.replaceAll('"','""')+'"';
  }).join(',')).join('\r\n')+'\r\n';
}

export function exportText(query: AnalyticsQuery, report: AnalyticsReport, items: TimelineItem[], asJson:boolean, detail:boolean) {
  const { signature: _signature, timeline: _timeline, dayAnchors: _anchors, ...stats } = report;
  const { excluded, ...range } = query;
  if (asJson) {
    return JSON.stringify({ range, excludedCount: excluded.length, ...stats, timeline: items,
      timelineLimited: items.length < report.openedMine + report.openedPeer + report.mentions + report.mentionAll }, null, 2);
  }
  if (detail) return csvText(timelineRows(items));
  const {total, longest, activeDays} = describe(report);
  return csvText([
    ['区间开始','区间结束','消息数','发送','收到','未知方向','活跃天数','最长连续天数','@我','@所有人'],
    [query.from??'不限',query.to??'不限',total,report.sent,report.received,report.unknown,activeDays,longest,report.mentions,report.mentionAll],
    [], ['会话','类型','发出','收到','我先开口','对方先开口','我平均回复秒数','对方平均回复秒数','群点名','首次聊天','最近聊天'],
    ...report.people.map(p => [p.name,p.isGroup?'群聊':'私聊',p.sent,p.received,p.openedMine,p.openedPeer,
      mean(p.myWait)??'',mean(p.peerWait)??'',p.mentions,stamp(p.firstAt),stamp(p.lastAt)]),
    [], ['群成员','消息数'], ...report.members.map(m=>[m.name,m.count]),
    [], ['日期','消息数'], ...Object.entries(report.days).sort(),
    [], ['小时','消息数'], ...report.hours.map((n,i)=>[i,n]),
    [], ['星期','消息数'], ...report.weekdays.map((n,i)=>[i+1,n]),
    [], ['消息类型','数量'], ...Object.entries(report.types),
    [], ['常用短语','出现次数'], ...report.phrases.map(p=>[p.text,p.count]),
    ...(report.annual?.months.length ? [[],['月份','私聊联系人','消息数'],
      ...report.annual.months.map(m=>[m.month,m.name,m.messages]),
      ...(report.annual.posts ? [[],['好友动态','收到的赞','收到的评论'],
        [report.annual.posts,report.annual.likes,report.annual.comments]] : [])] : []),
    ...(query.scope === 'work' ? [[],['已完成','进行中','其中需跟进'],[report.tasks.done,report.tasks.active,report.tasks.followUp]] : []),
  ]);
}
