import { parse } from 'chrono-node/zh';

export interface ChatDraft {
  chatKey?: string;
  title: string;
  day: string;
  time: string;
  evidence: string;
  reason: string;
}

export function suggestFileTasks(records: Array<{ id:string; sender:string; sent:string; text:string }>): ChatDraft[] {
  return records.flatMap(record => {
    const reference = new Date(record.sent.replace(' ', 'T'));
    return suggestTasks(record.text, reference).map((item,index) => ({
      ...item, chatKey: index ? record.id + '-' + index : record.id,
      evidence: [record.sent, record.sender, item.evidence].filter(Boolean).join(' · '),
    }));
  });
}

const action = /请|麻烦|记得|务必|帮忙|帮我|需要|发一下|给我|交给|整理|发给|提交|上交|交付|核对|转发|检查|联系|跟进|报名|查收|登记|汇报|填写|反馈|上传|开会|参会|参加|修改|补充|确认|安排|处理|打卡|回复|交回来|发出|发送|收集|准备|汇总|更新|修复|完成|交[一份下]|发新版|报价|交报|我来|我会/;
const ignore = /^(?:收到|谢谢|好的?|OK|可以|明白|没问题|辛苦了|知道了|同意|[嗯哦哈]+)[啊呀的啦！!。.，, ]*$|^(?:https?:\/\/\S+|\[.{1,8}\]|.*\.(?:png|jpe?g|gif|mp4|pdf|docx?|xlsx?|zip|rar|pptx?))$|撤回了一条消息|邀请.*加入了群聊/i;
const statusLine = /^(?:[已未待]处理|[已未]完成|完成情况|任务进度|任务总数|任务统计|剩余任务|工作进度|待办清单|处理进度)(?:任务|事项|工作)?[：:，、.。\s0-9个件项条/%]*$/;
const resolved = /(?:已[经]?|刚刚)(?:提交|完成|发|处理|交|更新|修复)|不用再?|不要再?|先别|不需要|无需|取消|已收到|办完了|发好了|发完了|已确认/;
const dateCue = /[今明后昨][天日早晚]|[上下本这]周|周[一二三四五六日天]|星期|[0-9一二三四五六七八九十]+[月号点时日]|[0-9]{1,2}[:：][0-9]{2}|中午|下午|早上|晚上|本月|今晚/;
const header = /^(?:.{1,45}?\s+)?(?:(?:\d{4}[\/年.-])?\d{1,2}[\/月.-]\d{1,2}日?|昨天|今天)?\s*(?:上午|下午|晚上)?\s*\d{1,2}[:：]\d{2}(?::\d\d)?\s*$/;
const clock = /(?:[0-9一二两三四五六七八九十]+[点时]|[0-9]{1,2}[:：][0-9]{2})/;
const pad = (n: number) => String(n).padStart(2,'0');
export function calendarDay(d: Date) {
  return [d.getFullYear(), pad(d.getMonth()+1), pad(d.getDate())].join('-');
}

// Only a suggestion. The reference date is chosen by the user, never the scan time.
export function suggestTasks(raw: string, reference: Date): ChatDraft[] {
  const drafts: ChatDraft[] = [];
  const seen = new Set<string>();
  for (const line of raw.split(/\r?\n|[；;]/u)) {
    const text = line.trim().replace(/^(?:[-•·]|[0-9]{1,2}[、.)])\s*/,'')
      .replace(/^(?:[^\s:：]{1,14}\s+)?\d{1,2}[:：]\d{2}\s+/,'')
      .replace(/^[^\s\d:：]{1,12}[:：]\s*(?![/])/,'').trim();
    if (text.length < 3 || ignore.test(text) || statusLine.test(line.trim()) || header.test(line.trim()) || resolved.test(text)) continue;
    const key = text.replace(/[\s,，。！!]/g,'');
    if (seen.has(key) || (!action.test(text) && !dateCue.test(text))) continue;
    const match = dateCue.test(text) ? parse(text.slice(0,500), reference, { forwardDate: true }) : [];
    const [when] = match;
    let day = '', time = '';
    if (when && match.length === 1 && !when.end && !/(?:上午|下午|晚上)?\d+小时/.test(when.text)) {
      const start = when.start;
      const hasTime = start.isCertain('hour') && clock.test(when.text);
      if (hasTime || start.isCertain('day') || start.isCertain('weekday')) {
        const d = start.date();
        if (Number.isFinite(d.getTime())) {
          day = calendarDay(d);
          if (hasTime) time = pad(d.getHours()) + ':' + pad(d.getMinutes());
        }
      }
    }
    if (!action.test(text) && (!day || text.replace(when?.text ?? '', '').trim().length < 2)) continue;
    seen.add(key);
    let title = text.replace(/^([@＠][^\s，,]+[\s，,]+)+/, '').trim() || text;
    if (day && when) {
      // Keep fuzzy periods like “明天下午” unless we can represent them precisely.
      const fuzzy = !time && /早|晚|上午|中午|下午|傍晚|夜/.test(when.text);
      const i = title.indexOf(when.text);
      if (!fuzzy && i >= 0 && /^(?:请|麻烦)?(?:在|于)?$/.test(title.slice(0,i))) {
        const stripped = title.slice(i + when.text.length).replace(/^(?:之前|以前|前)?[，,、\s]*/, '');
        if (stripped.length >= 3) title = stripped;
      }
    }
    drafts.push({ title: Array.from(title).slice(0,120).join(''), evidence: line.trim(), day, time,
      reason: match.length > 1 || when?.end ? '请核对多个时间' :
        /[？?吗]/.test(text) ? '需要答复？' : /[@＠]/.test(text) ? '请核对收件人' : '请核对归属' });
  }
  return drafts;
}
