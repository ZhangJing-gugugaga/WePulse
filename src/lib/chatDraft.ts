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

// 新版电脑微信的多选文本会把发言人、完整时间和正文放在不同行。
// 纯文本单独走这一步，结构化文件以来源字段为准，不把正文里的日期当成消息头。
const stamp = /^(\d{4})(?:年|[./-])(\d{1,2})(?:月|[./-])(\d{1,2})日?\s+(\d{1,2})[:：](\d{2})(?:[:：](\d{2}))?$/;
const senderStamp = /^(.{1,64}?)\s+(\d{4}(?:年|[./-]).+)$/;
const attachment = /^\[(?:文件|图片|视频|语音|音乐|位置|链接|名片|转账|红包|收藏|聊天记录|动画表情|表情|小程序|视频通话|语音通话)\]/;

export function suggestPastedTasks(raw: string, fallback: Date) {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const rows: ChatDraft[] = [];
  const dates = new Set<string>();
  let reference = fallback;
  let source = '';
  let first = 0;
  let stamped = 0;
  function flush(end: number) {
    const body = lines.slice(first, end).join('\n').trim();
    if (!body || (source && attachment.test(body) && !body.includes('\n'))) return;
    for (const row of suggestTasks(body, reference)) {
      rows.push(source ? { ...row, evidence: source + ' · ' + row.evidence } : row);
    }
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    const together = senderStamp.exec(line);
    const inline = together && stamp.exec(together[2]!);
    const next = !inline && line.length <= 65 && !stamp.test(line)
      ? stamp.exec(lines[i+1]?.trim() ?? '') : null;
    const match = inline || next;
    if (!match) continue;
    const sender = (inline ? together![1]! : line).replace(/^·/, '').replace(/[:：]$/, '').trim();
    if (!sender) continue;
    const [, y, m, d, h, min, sec] = match;
    const when = new Date(Number(y), Number(m)-1, Number(d), Number(h), Number(min), Number(sec ?? 0));
    if (Number(y) < 2000 || Number(y) > 2100 || when.getFullYear() !== Number(y) ||
        when.getMonth()+1 !== Number(m) || when.getDate() !== Number(d) ||
        when.getHours() !== Number(h) || when.getMinutes() !== Number(min) || Number(sec ?? 0) > 59) {
      return { rows: [], stamped: 0, days: 0, error: '第 ' + (i + (inline ? 1 : 2)) + ' 行的发言时间无效，请检查日期和钟点。' };
    }
    flush(i);
    reference = when;
    source = calendarDay(when) + ' ' + pad(when.getHours()) + ':' + min + ' · ' + sender;
    dates.add(calendarDay(when));
    stamped++;
    if (next) i++;
    first = i + 1;
  }
  flush(lines.length);
  return { rows, stamped, days: dates.size, error: '' };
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
    // chrono-node 对凌晨发出的“明天”可能沿用前一天。明确的相对日以发言日历为准。
    const input = text.slice(0,500);
    const dayAfter = /后[天日]/.test(input) && !/大后[天日]/.test(input);
    const match = dateCue.test(text) ? parse(dayAfter ? input.replace(/后[天日]/g, '明天') : input,
      reference, { forwardDate: true }) : [];
    const [when] = match;
    const phrase = when ? input.slice(when.index, when.index + when.text.length) : '';
    let day = '', time = '';
    if (when && match.length === 1 && !when.end && !/(?:上午|下午|晚上)?\d+小时/.test(when.text)) {
      const start = when.start;
      const hasTime = start.isCertain('hour') && clock.test(when.text);
      if (hasTime || start.isCertain('day') || start.isCertain('weekday')) {
        const d = start.date();
        if (Number.isFinite(d.getTime())) {
          const delta = /^明[天日早晚]/.test(phrase) ? 1 : /^后[天日]/.test(phrase) ? 2 : /^今[天日早晚]/.test(phrase) ? 0 : null;
          day = delta === null ? calendarDay(d)
            : calendarDay(new Date(reference.getFullYear(),reference.getMonth(),reference.getDate()+delta,12));
          if (hasTime) time = pad(d.getHours()) + ':' + pad(d.getMinutes());
        }
      }
    }
    if (!action.test(text) && (!day || text.replace(phrase, '').trim().length < 2)) continue;
    seen.add(key);
    let title = text.replace(/^([@＠][^\s，,]+[\s，,]+)+/, '').trim() || text;
    if (day && when) {
      // Keep fuzzy periods like “明天下午” unless we can represent them precisely.
      const fuzzy = !time && /早|晚|上午|中午|下午|傍晚|夜/.test(phrase);
      const i = title.indexOf(phrase);
      if (!fuzzy && i >= 0 && /^(?:请|麻烦)?(?:在|于)?$/.test(title.slice(0,i))) {
        const stripped = title.slice(i + phrase.length).replace(/^(?:之前|以前|前)?[，,、\s]*/, '');
        if (stripped.length >= 3) title = stripped;
      }
    }
    drafts.push({ title: Array.from(title).slice(0,120).join(''), evidence: line.trim(), day, time,
      reason: match.length > 1 || when?.end ? '请核对多个时间' :
        /[？?吗]/.test(text) ? '需要答复？' : /[@＠]/.test(text) ? '请核对收件人' : '请核对归属' });
  }
  return drafts;
}
