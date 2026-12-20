/**
 * 时间与文本显示工具（纯函数，无 IO，可单测）。
 *
 * 纪律：
 * - 只有日期没有钟点时只显示日期，**绝不编造钟点**（PRD 硬要求）。
 * - 过期时长以分钟入参，按「分钟 / 小时 / 天」分级显示。
 */

import type { IsoLocal, IsoUtc } from '../ipc/contract';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 同名的每日任务允许分别保存，日期和钟点均相同的仍需核对。 */
export function draftKey({title, day, time}: {title:string; day:string; time:string}) {
  const name = title.trim().replace(/[\s，。！？!?,]/gu,'').toLowerCase();
  return name ? JSON.stringify([name, day, time]) : '';
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 解析带偏移的 ISO 本地时间；解析失败返回 null（界面按「时间未知」处理） */
export function parseLocal(iso: IsoLocal | undefined | null): Date | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 取本地日期键 `YYYY-MM-DD`（用于按天折叠） */
export function dayKey(iso: IsoLocal | IsoUtc | undefined): string {
  const d = parseLocal(iso ?? undefined);
  if (!d) return '未知日期';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 是否与「今天」同一自然日 */
export function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** 相对「今天」的自然日差：0=今天，1=明天，-1=昨天 */
export function dayDiff(iso: IsoLocal | undefined, now: Date = new Date()): number | null {
  const d = parseLocal(iso);
  if (!d) return null;
  const a = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const b = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((a - b) / DAY);
}

/**
 * 截止时间显示：
 * - 有钟点：`今天 10:00` / `明天 09:00` / `12月12日 10:00`
 * - 无钟点：`今天` / `明天` / `12月12日`（不补钟点）
 */
export function formatDue(
  dueAtLocal: IsoLocal | undefined,
  hasClock: boolean,
  now: Date = new Date(),
): string {
  const d = parseLocal(dueAtLocal);
  if (!d) return '';
  const diff = dayDiff(dueAtLocal, now);
  let datePart: string;
  if (diff === 0) {
    datePart = '今天';
  } else if (diff === 1) {
    datePart = '明天';
  } else if (diff === -1) {
    datePart = '昨天';
  } else if (diff === 2) {
    datePart = '后天';
  } else if (diff !== null && diff > 2 && diff <= 6) {
    const week = ['日', '一', '二', '三', '四', '五', '六'];
    datePart = `周${week[d.getDay()] ?? ''}`;
  } else {
    datePart = `${d.getMonth() + 1}月${d.getDate()}日`;
  }
  if (!hasClock) return datePart;
  return `${datePart} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 消息/事件时间：`今天 09:12` / `12月10日 21:30` */
export function formatDateTime(iso: IsoLocal | IsoUtc | undefined): string {
  const d = parseLocal(iso ?? undefined);
  if (!d) return '';
  const diff = dayDiff(iso ?? undefined);
  const clock = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (diff === 0) return `今天 ${clock}`;
  if (diff === -1) return `昨天 ${clock}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${clock}`;
}

/** 只显示日期（覆盖范围、缺口等） */
export function formatDateOnly(iso: IsoLocal | IsoUtc | undefined): string {
  const d = parseLocal(iso ?? undefined);
  if (!d) return '—';
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/**
 * 过期时长：分钟 → 「已过期 25 分钟」/「已过期 3 小时」/「已过期 2 天」。
 * 未过期或无值返回空串。
 */
export function formatOverdue(overdueMinutes: number | undefined): string {
  if (overdueMinutes === undefined || overdueMinutes === null) return '';
  const m = Math.max(0, Math.floor(overdueMinutes));
  if (m < 1) return '';
  if (m < 60) return `已过期 ${m} 分钟`;
  const h = Math.floor(m / 60);
  if (h < 24) return `已过期 ${h} 小时`;
  const days = Math.floor(h / 24);
  return `已过期 ${days} 天`;
}

/** 相对时间（用于「上次读取」等次级信息） */
export function formatRelative(iso: IsoUtc | IsoLocal | undefined, now: Date = new Date()): string {
  const d = parseLocal(iso ?? undefined);
  if (!d) return '—';
  const delta = now.getTime() - d.getTime();
  if (delta < 0) return '刚刚';
  if (delta < MINUTE) return '刚刚';
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)} 分钟前`;
  if (delta < DAY) return `${Math.floor(delta / HOUR)} 小时前`;
  return `${Math.floor(delta / DAY)} 天前`;
}

/** 生成带本地偏移的 ISO 字符串（入参用，供快速新增/自定义推迟） */
export function toIsoLocal(d: Date): IsoLocal {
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

/** 把 `YYYY-MM-DDTHH:mm`（datetime-local 的值）转成带偏移的 ISO */
export function fromLocalInput(value: string): IsoLocal | undefined {
  if (!value) return undefined;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return undefined;
  return toIsoLocal(d);
}

/** 把 ISO 转成 `datetime-local` 控件需要的 `YYYY-MM-DDTHH:mm` */
export function toLocalInput(iso: IsoLocal | undefined): string {
  const d = parseLocal(iso);
  if (!d) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(
    d.getHours(),
  )}:${pad2(d.getMinutes())}`;
}

/** 今日下班时间（`HH:mm`）→ 今天该钟点的 Date；已过则取明天 */
export function offWorkDate(offWork: string, now: Date = new Date()): Date {
  const [hStr, mStr] = offWork.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h || 18, m || 0, 0, 0);
  if (d.getTime() <= now.getTime()) {
    d.setDate(d.getDate() + 1);
  }
  return d;
}

/** 明天上午（默认 09:00） */
export function tomorrowMorning(now: Date = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0, 0, 0);
}

/** 1 小时后 */
export function oneHourLater(now: Date = new Date()): Date {
  return new Date(now.getTime() + HOUR);
}

/** 今天 00:00（用于「归档今天之前的」） */
export function startOfToday(now: Date = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
}

/** N 天前的同一钟点 */
export function daysAgo(days: number, now: Date = new Date()): Date {
  return new Date(now.getTime() - days * DAY);
}

/** 单行省略的 tooltip 文本（长标题用） */
export function tooltipText(text: string): string {
  return text;
}

/** 是否超过单行省略阈值（>40 字视为长标题） */
export const LONG_TITLE_LEN = 40;
export function isLongTitle(text: string): boolean {
  return text.length > LONG_TITLE_LEN;
}

export function formatOverdueCompact(minutes?: number): string {
  return formatOverdue(minutes).replace('已过期 ', '逾期').replaceAll(' ', '');
}
