/**
 * 胶囊单一主信息优先级（纯函数，无 IO，单测见 `tests/statusPriority.test.ts`）。
 *
 * 优先级（DESIGN.md 第 2 节）：
 *   异常（微信断连 / 密钥失效 / 余额不足） > 已过期 > 正在读取 > 待办数或最近一条标题 > 已暂停提醒
 *
 * 四态判定：
 * - `toast` 由提醒事件驱动，不在本函数内决定；
 * - `panel` 由用户点击/托盘打开驱动；
 * - 其余由 `deriveRestState` 决定：0 条且无异常 → `strip`，否则 `capsule`。
 */

import type { ConnState, IslandState, Tone, TopPriority, TopPriorityKind } from '../ipc/contract';

/** 参与优先级计算的输入（刻意不依赖整个 IslandView，便于单测） */
export interface PriorityInput {
  conn: ConnState;
  overdueCount: number;
  reading: boolean;
  pendingCount: number;
  /** 待办数大于 0 时，胶囊显示的最近一条标题（可选） */
  topTitle?: string;
  paused: boolean;
  /** 待分析积压条数（次级信息，不参与优先级，仅在无更高优先级时并入文案） */
  modelPending?: number;
}

/** 异常连接态集合 */
export const ERROR_CONNS: readonly ConnState[] = ['disconnected', 'unsupported', 'noKey', 'balance'];

/** 异常态 → 日常用语（与 labels.ts 的 CONN_TEXT 同源，这里只取胶囊短文案） */
const CONN_SHORT: Record<ConnState, string> = {
  ok: '',
  disconnected: '微信已断开',
  unsupported: '微信版本不支持',
  noKey: '还没有填写密钥',
  balance: '余额不足',
};

/** 优先级序号：越小越优先 */
export const PRIORITY_ORDER: readonly TopPriorityKind[] = [
  'error',
  'overdue',
  'reading',
  'todo',
  'paused',
  'empty',
];

function isErrorConn(conn: ConnState): boolean {
  return ERROR_CONNS.includes(conn);
}

/**
 * 计算胶囊单一主信息。
 * 纯函数：相同输入必得相同输出。
 */
export function pickTopPriority(input: PriorityInput): TopPriority {
  const conn = input.conn;

  // 1. 异常
  if (isErrorConn(conn)) {
    const text = CONN_SHORT[conn] || '连接异常';
    const tone: Tone = conn === 'balance' || conn === 'noKey' ? 'warn' : 'danger';
    return { kind: 'error', text, tone };
  }

  // 2. 已过期
  if (input.overdueCount > 0) {
    return {
      kind: 'overdue',
      text: input.overdueCount === 1 ? '1 条已过期' : `${input.overdueCount} 条已过期`,
      tone: 'danger',
    };
  }

  // 3. 正在读取
  if (input.reading) {
    return { kind: 'reading', text: '正在读取', tone: 'neutral' };
  }

  // 4. 待办数或最近一条标题
  if (input.pendingCount > 0) {
    const title = (input.topTitle ?? '').trim();
    const text =
      title.length > 0
        ? `${input.pendingCount} 条 · ${title}`
        : input.pendingCount === 1
          ? '1 条待办'
          : `${input.pendingCount} 条待办`;
    return { kind: 'todo', text, tone: 'neutral' };
  }

  // 5. 已暂停提醒
  if (input.paused) {
    return { kind: 'paused', text: '已暂停提醒', tone: 'warn' };
  }

  // 6. 空闲
  return { kind: 'empty', text: '暂无待办', tone: 'neutral' };
}

/**
 * 静息态（用户没有主动展开、也没有通知卡时）应处的态：
 * - 0 条待办且无异常 → `strip`（静默细条）
 * - 否则 → `capsule`
 */
export function deriveRestState(input: PriorityInput): IslandState {
  if (input.pendingCount > 0) return 'capsule';
  if (isErrorConn(input.conn)) return 'capsule';
  return 'strip';
}

/** 细条是否需要透出微弱状态色（有异常或过期时） */
export function stripNeedsTint(input: PriorityInput): boolean {
  return isErrorConn(input.conn) || input.overdueCount > 0;
}

/** 细条的状态色 */
export function stripTone(input: PriorityInput): Tone {
  if (isErrorConn(input.conn)) {
    return input.conn === 'balance' || input.conn === 'noKey' ? 'warn' : 'danger';
  }
  if (input.overdueCount > 0) return 'danger';
  return 'neutral';
}

/**
 * 四态逻辑尺寸（DIP），与 Rust `platform/windows.rs` 保持一致。
 * `panel` 的高度由内容决定，上限为屏高的 55%。
 */
export const ISLAND_SIZES: Record<IslandState, { width: number; height: number }> = {
  strip: { width: 120, height: 6 },
  capsule: { width: 320, height: 40 },
  panel: { width: 380, height: 420 },
  toast: { width: 340, height: 112 },
};

/** 面板高度上限比例（相对屏幕工作区高度） */
export const PANEL_MAX_RATIO = 0.55;

/** 面板最小高度（内容很少时也不至于塌成一条） */
export const PANEL_MIN_HEIGHT = 220;

/** 把内容高度钳制到 [PANEL_MIN_HEIGHT, 屏高 * 55%] */
export function clampPanelHeight(contentHeight: number, screenHeight: number): number {
  const max = Math.max(PANEL_MIN_HEIGHT, Math.floor(screenHeight * PANEL_MAX_RATIO));
  return Math.min(Math.max(Math.round(contentHeight), PANEL_MIN_HEIGHT), max);
}
