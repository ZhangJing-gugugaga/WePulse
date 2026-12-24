/**
 * 快速新增自然语言时间与提醒解析（纯函数，可单测）。
 *
 * 规则：
 * - 识别明确时间并区分为「提醒时间（提醒我去问/做）」与「交付截止时间」。
 * - 「提醒我…」不顺手改写成对方交付截止，只设提醒时间。
 * - 含提醒意图但无法解析具体时间时，显式返回 `needsTimeClarification=true`，绝不悄悄忽略。
 */

import { parse } from 'chrono-node/zh';
import type { IsoLocal } from '../ipc/contract';

function localIsoOf(d: Date): IsoLocal {
  const offsetMin = -d.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const oh = pad2(Math.floor(abs / 60));
  const om = pad2(abs % 60);
  return (
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` +
    `T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}${sign}${oh}:${om}`
  );
}

export interface ParsedQuickAdd {
  /** 去掉前缀时间/提醒引导后的干净事项标题 */
  title: string;
  /** 原始输入 */
  raw: string;
  /** 识别到的意图：提醒自己 vs 交付截止 vs 无时间 */
  kind: 'reminder' | 'due' | 'none';
  /** 提醒时间（本地 ISO），仅当 kind='reminder' 或同时设了提醒时有值 */
  remindAt?: IsoLocal;
  /** 截止时间（本地 ISO），仅当明确表达交付截止时有值 */
  dueAtLocal?: IsoLocal;
  dueHasClock: boolean;
  /** 识别到的时间片段原文 */
  matchedPhrase?: string;
  /** 面向用户的可读反馈，例如「明天 15:00」 */
  timeLabel?: string;
  /** 用户写了「提醒/记得」但没识别出具体时间 */
  needsTimeClarification: boolean;
  /** 无法识别时的原因提示 */
  clarificationHint?: string;
}

const REMINDER_CUE = /(?:提醒我|叫我|闹钟|定时提醒|到点提醒|记得提醒|提醒一下)/;
const TIME_VAGUE_CUE = /(?:过几天|回头|稍后|改天|晚点|抽空|有空|这几天|近期|尽快)/;
const CLOCK_CUE = /(?:[0-9一二两三四五六七八九十]+[点时]|[0-9]{1,2}[:：][0-9]{2}|中午|下班前|上班前|秒后|分钟后|小时后)/;

const CN_DIGIT: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

function parseCnNumber(raw: string): number | null {
  if (/^\d+$/.test(raw)) return Number(raw);
  if (raw === '十') return 10;
  if (raw.length === 1 && raw in CN_DIGIT) return CN_DIGIT[raw]!;
  const tenIdx = raw.indexOf('十');
  if (tenIdx >= 0) {
    const left = raw.slice(0, tenIdx);
    const right = raw.slice(tenIdx + 1);
    const tens = left ? CN_DIGIT[left] : 1;
    const ones = right ? CN_DIGIT[right] : 0;
    if (tens !== undefined && ones !== undefined) return tens * 10 + ones;
  }
  return null;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function formatReminderStamp(iso: IsoLocal, now: Date = new Date()): string {
  const target = new Date(iso);
  if (Number.isNaN(target.getTime())) return '';
  const deltaSec = Math.round((target.getTime() - now.getTime()) / 1000);
  const clock = `${pad2(target.getHours())}:${pad2(target.getMinutes())}`;
  const clockSec = `${clock}:${pad2(target.getSeconds())}`;
  if (deltaSec > 0 && deltaSec <= 90) {
    return `${deltaSec} 秒后（${clockSec}）`;
  }
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetDay = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  const diffDays = Math.round((targetDay - dayStart) / 86_400_000);
  if (diffDays === 0) return `今天 ${clock}`;
  if (diffDays === 1) return `明天 ${clock}`;
  if (diffDays === 2) return `后天 ${clock}`;
  return `${target.getMonth() + 1}月${target.getDate()}日 ${clock}`;
}

/** 解析相对秒/分/小时：「5秒后」「10分钟后」「半小时后」「2小时后」 */
function parseRelativeOffset(input: string, now: Date): { date: Date; phrase: string; index: number } | null {
  const half = /(?:过)?半(?:个)?小时(?:后|以后)?/.exec(input);
  if (half) {
    return {
      date: new Date(now.getTime() + 30 * 60_000),
      phrase: half[0],
      index: half.index,
    };
  }
  const rel = /(?:过)?([0-9一二两三四五六七八九十]{1,3})\s*(?:个)?\s*(秒钟?|分钟?|小时)(?:后|以后|之内)?/.exec(input);
  if (!rel) return null;
  const num = parseCnNumber(rel[1]!);
  if (num === null || num <= 0) return null;
  const unit = rel[2]!;
  const ms = unit.startsWith('秒') ? num * 1000 : unit.startsWith('分') ? num * 60_000 : num * 3_600_000;
  return {
    date: new Date(now.getTime() + ms),
    phrase: rel[0],
    index: rel.index,
  };
}

/** 精确解析中文日+时段+钟点（弥补 chrono-node 对「明天下午三点半」「后天上午十点」「今天下班前」的差异） */
function parseExplicitChineseDateTime(
  input: string,
  now: Date,
): { date: Date; phrase: string; index: number; hasClock: boolean } | null {
  const re =
    /(今天|今日|明天|明日|后天|后日|大后天|今晚|明早|明晚|下周[一二三四五六日天]|周[一二三四五六日天])?\s*(凌晨|早上|早间|上午|中午|下午|傍晚|晚上|晚间|下班前|上班前)?\s*(?:([0-9]{1,2})[:：]([0-9]{2})|([0-9一二两三四五六七八九十]{1,3})[点时](?:(半)|([0-9一二三四五六七八九十]{1,3})分?)?)?(?:前|以前|之前|左右)?/;
  const match = re.exec(input);
  if (!match || !match[0].trim()) return null;

  const [full, dayWord, period, hhNum, mmNum, hhCn, halfWord, mmCn] = match;
  const hasExplicitClock = Boolean(hhNum || hhCn || period === '下班前' || period === '上班前' || period === '中午');
  if (!dayWord && !hasExplicitClock) return null;

  let dayOffset: number | null = null;
  if (dayWord === '今天' || dayWord === '今日' || dayWord === '今晚') dayOffset = 0;
  else if (dayWord === '明天' || dayWord === '明日' || dayWord === '明早' || dayWord === '明晚') dayOffset = 1;
  else if (dayWord === '后天' || dayWord === '后日') dayOffset = 2;
  else if (dayWord === '大后天') dayOffset = 3;
  else if (dayWord && (dayWord.startsWith('周') || dayWord.startsWith('下周'))) {
    const map: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 };
    const targetDow = map[dayWord.slice(-1)] ?? 1;
    const curDow = now.getDay();
    let diff = (targetDow - curDow + 7) % 7;
    if (dayWord.startsWith('下周')) diff += diff === 0 ? 7 : 7 - (curDow === 0 ? 0 : 0);
    if (dayWord.startsWith('下周')) {
      const mondayOffset = (1 - curDow + 7) % 7 || 7;
      const idx = targetDow === 0 ? 6 : targetDow - 1;
      diff = mondayOffset + idx;
    } else if (diff === 0 && !hasExplicitClock) {
      diff = 0;
    }
    dayOffset = diff;
  }

  let hour = 9;
  let minute = 0;
  let hasClock = false;

  if (hhNum) {
    hour = Number(hhNum);
    minute = Number(mmNum ?? 0);
    hasClock = true;
  } else if (hhCn) {
    const parsedH = parseCnNumber(hhCn);
    if (parsedH === null || parsedH > 24) return null;
    hour = parsedH;
    minute = halfWord ? 30 : mmCn ? (parseCnNumber(mmCn) ?? 0) : 0;
    hasClock = true;
  } else if (period === '下班前') {
    hour = 18;
    minute = 0;
    hasClock = true;
  } else if (period === '上班前' || dayWord === '明早') {
    hour = 9;
    minute = 0;
    hasClock = true;
  } else if (period === '中午') {
    hour = 12;
    minute = 0;
    hasClock = true;
  }

  if (hasClock) {
    if ((period === '下午' || period === '傍晚' || period === '晚上' || period === '晚间' || dayWord === '今晚' || dayWord === '明晚') && hour >= 1 && hour <= 11) {
      hour += 12;
    } else if (period === '中午' && hour >= 1 && hour <= 4) {
      hour += 12;
    }
  }

  if (hour > 23 || minute > 59) return null;

  const target = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + (dayOffset ?? 0),
    hasClock ? hour : 18,
    hasClock ? minute : 0,
    0,
    0,
  );
  if (dayOffset === null && hasClock && target.getTime() <= now.getTime()) {
    target.setDate(target.getDate() + 1);
  }
  return {
    date: target,
    phrase: full.trim(),
    index: match.index,
    hasClock,
  };
}

function cleanTitle(raw: string, phrase: string, isReminder: boolean): string {
  let text = raw.trim();
  if (phrase) {
    const idx = text.indexOf(phrase);
    if (idx >= 0) {
      const before = text.slice(0, idx).replace(/(?:在|于|请|麻烦)?\s*$/, '');
      const after = text.slice(idx + phrase.length);
      text = `${before} ${after}`.trim();
    }
  }
  if (isReminder) {
    text = text
      .replace(/^(?:请|麻烦)?(?:定时|到点)?(?:提醒我|提醒一下|提醒|叫我|记得提醒)\s*[：:，,、]?\s*/, '')
      .replace(/(?:提醒我|提醒一下)\s*$/, '')
      .trim();
  }
  text = text.replace(/^[，,、：:\s]+/, '').replace(/\s{2,}/g, ' ').trim();
  return text.length >= 2 ? text.slice(0, 120) : raw.trim().slice(0, 120);
}

export function parseQuickAdd(raw: string, now: Date = new Date()): ParsedQuickAdd {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      title: '',
      raw,
      kind: 'none',
      dueHasClock: false,
      needsTimeClarification: false,
    };
  }

  const isReminder = REMINDER_CUE.test(trimmed);

  // 1. 相对偏移（支持秒/分/小时，便于短时提醒验证）
  const rel = parseRelativeOffset(trimmed, now);
  if (rel) {
    const iso = localIsoOf(rel.date);
    const title = cleanTitle(trimmed, rel.phrase, isReminder);
    return {
      title,
      raw: trimmed,
      kind: isReminder ? 'reminder' : 'due',
      ...(isReminder ? { remindAt: iso } : { dueAtLocal: iso }),
      dueHasClock: true,
      matchedPhrase: rel.phrase,
      timeLabel: formatReminderStamp(iso, now),
      needsTimeClarification: false,
    };
  }

  // 2. 中文显式日期+时段+钟点
  const cn = parseExplicitChineseDateTime(trimmed, now);
  if (cn && (cn.hasClock || !isReminder)) {
    const iso = localIsoOf(cn.date);
    const title = cleanTitle(trimmed, cn.phrase, isReminder);
    if (isReminder && !cn.hasClock) {
      return {
        title,
        raw: trimmed,
        kind: 'none',
        dueHasClock: false,
        matchedPhrase: cn.phrase,
        needsTimeClarification: true,
        clarificationHint: `识别到「${cn.phrase}」但缺少具体钟点，请选择提醒时间或仅记文字`,
      };
    }
    return {
      title,
      raw: trimmed,
      kind: isReminder ? 'reminder' : 'due',
      ...(isReminder ? { remindAt: iso } : { dueAtLocal: iso }),
      dueHasClock: cn.hasClock,
      matchedPhrase: cn.phrase,
      timeLabel: cn.hasClock ? formatReminderStamp(iso, now) : cn.phrase,
      needsTimeClarification: false,
    };
  }

  // 3. 复用 chrono-node/zh 兜底（如「12月25日 14:30」「下周三 10:00」）
  const results = parse(trimmed, now, { forwardDate: true });
  const first = results[0];
  if (first) {
    const d = first.start.date();
    const hasClock = first.start.isCertain('hour') && CLOCK_CUE.test(first.text);
    if (Number.isFinite(d.getTime()) && (!isReminder || hasClock)) {
      const iso = localIsoOf(d);
      const title = cleanTitle(trimmed, first.text, isReminder);
      return {
        title,
        raw: trimmed,
        kind: isReminder ? 'reminder' : 'due',
        ...(isReminder ? { remindAt: iso } : { dueAtLocal: iso }),
        dueHasClock: hasClock,
        matchedPhrase: first.text,
        timeLabel: hasClock ? formatReminderStamp(iso, now) : first.text,
        needsTimeClarification: false,
      };
    }
  }

  // 4. 有提醒意图但无具体时间（诚实提醒，绝不静默丢掉）
  if (isReminder) {
    return {
      title: cleanTitle(trimmed, '', true),
      raw: trimmed,
      kind: 'none',
      dueHasClock: false,
      needsTimeClarification: true,
      clarificationHint: TIME_VAGUE_CUE.test(trimmed)
        ? '时间表述较模糊，无法自动定时。请在下方选定具体提醒时间，或选择仅记文字。'
        : '未识别出具体提醒时间。请在下方选定时间，或选择仅记文字（不会自动响铃）。',
    };
  }

  return {
    title: trimmed.slice(0, 120),
    raw: trimmed,
    kind: 'none',
    dueHasClock: false,
    needsTimeClarification: false,
  };
}
