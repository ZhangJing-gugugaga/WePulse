import { articleSamples, listArticles } from './articleSamples';
import { outsideSnapZone } from '../island/dragAnchor';
/**
 * `VITE_USE_MOCK=1` 时的内存实现。**契约与真实后端完全同构**（同一份 `contract.ts`）。
 *
 * 用途：
 * - 前端在 Rust 后端未就绪时独立走通全部交互；
 * - 浏览器内验证四态、清单、详情、设置、引导与降级状态。
 *
 * 场景开关（URL 查询参数 `mock`）：
 * - 缺省 / `ok`：微信可用、密钥可用（默认演示数据）
 * - `nowx`：未登录微信
 * - `wxversion`：微信版本不支持
 * - `security`：被安全软件拦截
 * - `needpath`：找不到聊天记录存放位置（展示路径配置指引）
 * - `unreadable`：已定位本机记录，尚无可交付读取条件
 * - `notlogged`：数据根已找到、但微信还没登录（引导登录，不显示路径指引）
 * - `nokey`：没有密钥（识别降级 + 待分析）
 * - `balance`：余额不足（识别降级 + 待分析）
 * - `envkey`：密钥由开发环境注入（`keySource='env'`，界面只报来源、不显示密钥任何字符）
 *
 * 调试入口：`window.__wepulseMock`（含 `layoutLog` / `scenario` / `reset()`）。
 *
 * 纪律：这里的样例数据全部为**合成内容**，不含任何真实聊天记录或密钥。
 */

import type {
  AppError,
  Bucket,
  CommandArgs,
  CommandName,
  CommandResult,
  ConfigPatch,
  ConfigView,
  ConnState,
  CoverageView,
  EventName,
  GroupProgress,
  GroupView,
  IslandState,
  IslandView,
  KeySource,
  MsgDetail,
  MsgItem,
  PurgePreview,
  ReadStateView,
  RejectRuleView,
  TestResult,
  TodoDetail,
  TodoItem,
  TodoSource,
  TodoStatus,
} from './contract';
import { makeAppError } from '../lib/labels';
import {
  daysAgo,
  formatOverdue,
  offWorkDate,
  oneHourLater,
  parseLocal,
  startOfToday,
  toIsoLocal,
  tomorrowMorning,
} from '../lib/format';
import { deriveRestState, pickTopPriority } from '../island/statusPriority';
import { getTodoMeta, resetPmStore, seedTodoMetaIfAbsent } from '../lib/pmMeta';

// ---------------------------------------------------------------------------
// 内部类型
// ---------------------------------------------------------------------------

interface MockMsg extends MsgDetail {
  replyDirection?: 'mine' | 'followUp';
  dedupeKey: string;
  sentAtUtc: string;
}

interface MockTodo extends TodoDetail {
  /** 排序用：最近一次用户动作时间（UTC ISO） */
  lastActionAt: string;
  /** 完成前的状态，用于撤销 */
  prevStatus?: TodoStatus;
  /** 记录关闭原因 */
  closedReason?: string;
}

interface MockRule {
  id: string;
  kind: 'not_mine_msg' | 'not_mine_pattern' | 'ignore_kind' | 'transfer_out';
  groupId?: string;
  pattern?: string;
  scope: 'single' | 'group' | 'account';
  createdAt: string;
  revokedAt?: string;
}

type Listener = (payload: unknown) => void;

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

let idSeq = 1;
function nextId(prefix: string): string {
  idSeq += 1;
  return `${prefix}-${idSeq}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function localIso(d: Date): string {
  return toIsoLocal(d);
}

function utcIso(d: Date): string {
  return d.toISOString();
}

function shiftMinutes(base: Date, minutes: number): Date {
  return new Date(base.getTime() + minutes * 60_000);
}

function shiftDays(base: Date, days: number, hour = 10, minute = 0): Date {
  return new Date(
    base.getFullYear(),
    base.getMonth(),
    base.getDate() + days,
    hour,
    minute,
    0,
    0,
  );
}

function readScenario(): string {
  if (typeof window === 'undefined') return 'ok';
  const params = new URLSearchParams(window.location.search);
  return params.get('mock') ?? 'ok';
}

/** 场景 → 连接态 */
function scenarioConn(scenario: string): ConnState {
  switch (scenario) {
    case 'needpath':
      return customStorageRoot ? 'ok' : 'disconnected';
    case 'multiwx':
    case 'stoppedwx':
    case 'uninstalledwx':
    case 'notlogged':
    case 'unreadable':
    case 'security':
    case 'nowx':
      return 'disconnected';
    case 'wxversion':
      return 'unsupported';
    case 'nokey':
      return 'noKey';
    case 'balance':
      return 'balance';
    default:
      return 'ok';
  }
}

/** 场景 → 微信检测结果里的错误码 */
function scenarioWxError(scenario: string): AppError | undefined {
  switch (scenario) {
    case 'stoppedwx':
      return makeAppError('WX_NOT_LOGGED_IN');
    case 'multiwx':
    case 'uninstalledwx':
    case 'unreadable':
      return makeAppError('WX_KEY_UNAVAILABLE');
    case 'needpath':
      return customStorageRoot ? undefined : makeAppError('WX_NO_LOCAL_RECORD');
    case 'notlogged':
    case 'nowx':
      return makeAppError('WX_NOT_LOGGED_IN', 'mock: 未登录');
    case 'wxversion':
      return makeAppError('WX_VERSION_UNSUPPORTED', 'mock: 4.9.9.9');
    case 'security':
      return makeAppError('WX_BLOCKED_BY_SECURITY', 'mock: 拦截');
    default:
      return undefined;
  }
}

/** 该场景是否需要成员手工指定聊天记录存放位置 */
function scenarioNeedsPath(scenario: string): boolean {
  return scenario === 'needpath';
}

/** 识别服务是否可用（不可用时走本地规则降级 + 待分析） */
function analysisDegraded(scenario: string): boolean {
  return scenario === 'nokey' || scenario === 'balance';
}

/** 当前密钥来源（只报来源，不携带密钥任何字符） */
function keySourceOf(): KeySource {
  if (!keyPresent) return 'none';
  return keyFromEnv ? 'env' : 'dpapi';
}

/** 对外配置视图：密钥来源实时派生，绝不携带密钥值 */
function viewCfg(): ConfigView {
  return { ...cfg, groups, advanced: { ...cfg.advanced, keySource: keySourceOf() } };
}

// ---------------------------------------------------------------------------
// 状态
// ---------------------------------------------------------------------------

const listeners = new Map<EventName, Set<Listener>>();

/** `island_layout` 调用记录（验收第 3 项用） */
export const layoutLog: { state: IslandState; anchor: string; width: number; height: number; at: string }[] = [];

let scenario = readScenario();

/** 默认配置（reset 时重建，避免上一次会话的残留） */
function defaultCfg(currentGroups: GroupView[]): ConfigView {
  return {
    onboardStep: 0,
    onboardDone: false,
    localList: false,
    account: { maskedId: 'wx***01', wxVersion: '4.2.0.53', lastOkReadAt: utcIso(shiftMinutes(new Date(), -42)) },
    groups: currentGroups,
    read: { mode: 'scheduled', intervalMinutes: 15, firstDays: 3 },
    identity: { myAliases: ['阿远', '小远'] },
    reminders: {
      enabled: true,
      leadMinutes: 30,
      highUrgencyCard: true,
      dndFrom: '22:00',
      dndTo: '08:00',
      workStart: '09:00',
      offWork: '18:00',
    },
    display: { mode: 'island', pinned: false, reduceMotion: false, anchor: 'top', offset: 0 },
    privacy: { modelNoticeAccepted: false, wxRiskAccepted: false },
    usage: { todayCalls: 12, monthCalls: 168, todayEstMicro: 36_000, monthEstMicro: 512_000, capDailyCalls: 400, capMonthlyCalls: 8000 },
    advanced: {
      model: 'Hy4-Flash',
      baseUrl: 'https://aiping.cn/api/v1',
      updateUrl: 'https://moonzj.com/wepulse/latest.json',
      defaultUpdateUrl: 'https://moonzj.com/wepulse/latest.json',
    },
  };
}

let cfg: ConfigView = defaultCfg([]);

let groups: GroupView[] = [];
let hasDirectory=false;
let recentSearches: {id:number;word:string;group:string;at:string}[]=[];
let searchSerial=0;
let messages: MockMsg[] = [];
const ignoredReplies = new Set<number>();
let todos: MockTodo[] = [];
let rules: MockRule[] = [];
let keyPresent = scenario !== 'nokey';
/** 密钥是否来自开发环境注入（`?mock=envkey` 场景） */
let keyFromEnv = scenario === 'envkey';
let lastTestResult: TestResult | undefined = undefined;
/** 成员手工指定的聊天记录存放位置（`wx_set_storage_root` 写入；undefined 表示还没指定） */
let customStorageRoot: string | undefined = undefined;
let notifyPaused = false;
let notifyUntil: string | undefined = undefined;
let articles = articleSamples(new Date().toISOString());
let detached = false;
let panelVisible = false;
let forcedIslandState: IslandState | null = null;
let firstReadDone = false;

let readState: ReadStateView = {
  running: false,
  totalGroups: 0,
  doneGroups: 0,
  perGroup: [],
  pendingAnalysis: 0,
};

let readTimers: ReturnType<typeof setTimeout>[] = [];
let currentRunId: string | null = null;

// ---------------------------------------------------------------------------
// 事件
// ---------------------------------------------------------------------------

/** 跨窗口同步：设置窗口 / 便签窗口 / 灵动岛各自持有一份 mock，用 BroadcastChannel 互通 */
const CHANNEL_NAME = 'wepulse-mock-bus';
const channel: BroadcastChannel | null =
  typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL_NAME);

function emitLocal(name: EventName, payload: unknown): void {
  const set = listeners.get(name);
  if (!set) return;
  set.forEach((fn) => {
    try {
      fn(payload);
    } catch (e) {
      // 监听器异常不影响其它监听器
      // eslint-disable-next-line no-console
      console.error('[mock] 事件处理出错', name, e);
    }
  });
}

function emit<K extends EventName>(name: K, payload: unknown): void {
  emitLocal(name, payload);
  try {
    channel?.postMessage({ name, payload, state: snapshot() });
  } catch {
    /* 跨窗口广播失败不影响本窗口 */
  }
}

/** 跨窗口状态快照：让设置 / 便签 / 灵动岛各自的 mock 实例保持一致（不含任何密钥值） */
function snapshot(): unknown {
  return { todos, groups, cfg, rules, keyPresent, keyFromEnv, lastTestResult, ignored: [...ignoredReplies] };
}

function applySnapshot(raw: unknown): void {
  if (!raw || typeof raw !== 'object') return;
  const s = raw as {
    todos?: MockTodo[];
    ignored?: number[];
    groups?: GroupView[];
    cfg?: ConfigView;
    rules?: MockRule[];
    keyPresent?: boolean;
    keyFromEnv?: boolean;
    lastTestResult?: TestResult;
  };
  if (Array.isArray(s.todos)) todos = s.todos;
  if (Array.isArray(s.ignored)) {
    ignoredReplies.clear();
    s.ignored.forEach(id => ignoredReplies.add(id));
  }
  if (Array.isArray(s.groups)) groups = s.groups;
  if (s.cfg) cfg = s.cfg;
  if (Array.isArray(s.rules)) rules = s.rules;
  if (typeof s.keyPresent === 'boolean') keyPresent = s.keyPresent;
  if (typeof s.keyFromEnv === 'boolean') keyFromEnv = s.keyFromEnv;
  if ('lastTestResult' in s) lastTestResult = s.lastTestResult;
  refreshAll();
}

if (channel) {
  // 先应用快照、再派发事件，保证监听器读到的是最新状态
  channel.addEventListener('message', (ev: MessageEvent) => {
    const data = ev.data as { state?: unknown } | null;
    if (data && data.state) {
      applySnapshot(data.state);
    }
  });
}

export function mockListen(name: EventName, handler: (payload: unknown) => void): () => void {
  let set = listeners.get(name);
  if (!set) {
    set = new Set<Listener>();
    listeners.set(name, set);
  }
  set.add(handler);

  const onBus = (ev: MessageEvent): void => {
    const data = ev.data as { name?: string; payload?: unknown } | null;
    if (data && data.name === name) {
      handler(data.payload);
    }
  };
  channel?.addEventListener('message', onBus);

  return () => {
    const s = listeners.get(name);
    if (s) {
      s.delete(handler);
    }
    channel?.removeEventListener('message', onBus);
  };
}

// ---------------------------------------------------------------------------
// 样例数据（合成）
// ---------------------------------------------------------------------------

function buildGroups(): GroupView[] {
  const now = new Date();
  const base: GroupView[] = [
    {
      id: 'g-project',
      name: '项目推进群',
      memberCount: 23,
      selected: true,
      paused: false,
      policy: 'all',
      myAliases: ['阿远'],
      coverage: {
        groupId: 'g-project',
        groupName: '项目推进群',
        source: 'builtin',
        coveredFrom: localIso(shiftDays(now, -6, 9, 0)),
        coveredTo: localIso(shiftMinutes(now, -42)),
        lastOkAt: utcIso(shiftMinutes(now, -42)),
        gaps: [],
      },
    },
    {
      id: 'g-dev',
      name: '开发群',
      memberCount: 41,
      selected: true,
      paused: false,
      policy: 'all',
      myAliases: ['阿远'],
      coverage: {
        groupId: 'g-dev',
        groupName: '开发群',
        source: 'builtin',
        coveredFrom: localIso(shiftDays(now, -6, 9, 0)),
        coveredTo: localIso(shiftMinutes(now, -42)),
        lastOkAt: utcIso(shiftMinutes(now, -42)),
        gaps: [
          {
            from: localIso(shiftDays(now, -3, 14, 0)),
            to: localIso(shiftDays(now, -3, 16, 30)),
            reason: '这段时间本机没有同步到消息',
          },
        ],
      },
    },
    {
      id: 'g-collab',
      name: '协作群',
      memberCount: 12,
      selected: true,
      paused: false,
      policy: 'all',
      myAliases: ['小远'],
      coverage: {
        groupId: 'g-collab',
        groupName: '协作群',
        source: 'builtin',
        coveredFrom: localIso(shiftDays(now, -6, 9, 0)),
        coveredTo: localIso(shiftMinutes(now, -42)),
        lastOkAt: utcIso(shiftMinutes(now, -42)),
        gaps: [],
      },
    },
    {
      id: 'g-client',
      name: '客户对接群',
      memberCount: 9,
      selected: true,
      paused: false,
      policy: 'all',
      myAliases: ['阿远'],
      coverage: {
        groupId: 'g-client',
        groupName: '客户对接群',
        source: 'builtin',
        coveredFrom: localIso(shiftDays(now, -6, 9, 0)),
        coveredTo: localIso(shiftMinutes(now, -35)),
        lastOkAt: utcIso(shiftMinutes(now, -35)),
        gaps: [],
      },
    },
    ...(
      [
        ['g-contract', '大客户华东合同群', 18],
        ['g-finance', '商务报价结算群', 15],
        ['g-design', '视觉交付评审群', 16],
        ['g-qa', '测试验收联调群', 27],
        ['g-ops', '交付运维值班群', 22],
        ['g-mobile', '客户端发版群', 31],
        ['g-data', '数据中台对接群', 19],
        ['g-security', '合规安评专项群', 11],
        ['g-channel', '渠道伙伴推进群', 25],
        ['g-pilot', '标杆客户试点群', 14],
        ['g-hardware', '硬件联调交付群', 17],
      ] as const
    ).map(([id, name, memberCount]) => ({
      id,
      name,
      memberCount,
      selected: true,
      paused: false,
      policy: 'all' as const,
      myAliases: ['阿远'],
      coverage: {
        groupId: id,
        groupName: name,
        source: 'builtin' as const,
        coveredFrom: localIso(shiftDays(now, -6, 9, 0)),
        coveredTo: localIso(shiftMinutes(now, -30)),
        lastOkAt: utcIso(shiftMinutes(now, -30)),
        gaps: [],
      },
    })),
    {
      id: 'g-admin',
      name: '行政通知群',
      memberCount: 120,
      selected: false,
      paused: true,
      policy: 'paused',
      myAliases: [],
    },
  ];
  return base;
}

function makeMsg(
  id: number,
  groupId: string,
  senderName: string,
  sentAt: Date,
  text: string,
  extra: Partial<MockMsg> = {},
): MockMsg {
  return {
    id,
    groupId,
    senderName,
    sentAtLocal: localIso(sentAt),
    sentAtUtc: utcIso(sentAt),
    text,
    textDecoded: true,
    isSystem: false,
    withdrawn: false,
    hasTodo: false,
    typeCode: 1,
    todos: [],
    dedupeKey: `s:${1000 + id}`,
    ...extra,
  };
}

function buildMessages(): MockMsg[] {
  const now = new Date();
  const list: MockMsg[] = [
    makeMsg(101, 'demo_lin', '林晓', shiftDays(now,-3,11,10), '改版的评审原型周四可以看吗？',{conversationType:'private'}),
    makeMsg(102, 'demo_lin', '阿远', shiftDays(now,-3,11,18), '可以，整理后发你',{conversationType:'private'}),
    makeMsg(103, 'demo_lin', '林晓', shiftDays(now,-1,16,21), '收到，明天一起过一遍。',{conversationType:'private'}),
    makeMsg(23, 'g-project', '小陈', shiftDays(now, 0, 11, 45), '@阿远 评审时间能确认吗？', {
      replyDirection: 'mine', quote: { senderName: '阿远', text: '评审暂定明天下午三点。' },
    }),
    makeMsg(24, 'g-dev', '阿远', shiftDays(now, 0, 11, 40), '@小林 联调排期可以定了吗？', {
      replyDirection: 'followUp',
    }),
    makeMsg(25, 'g-dev', '小林', shiftDays(now, 0, 11, 50), '@阿远 明天可以演示吗？', {
      quote: {senderName:'阿远',text:'@小林 联调排期可以定了吗？'},
      replyDirection: 'mine',
    }),
    makeMsg(1, 'g-project', '小陈', shiftDays(now, -1, 21, 40), '@阿远 明天上午十点前发新版报价'),
    makeMsg(2, 'g-project', '小陈', shiftDays(now, -1, 22, 5), '可以延到中午'),
    makeMsg(3, 'g-project', '阿远', shiftDays(now, -1, 22, 30), '收到'),
    makeMsg(4, 'g-dev', '小林', shiftDays(now, 0, 8, 20), '十点前给你数据'),
    makeMsg(5, 'g-project', '阿远', shiftDays(now, 0, 8, 50), '我明天上班前把会议纪要发出来'),
    makeMsg(6, 'g-project', '小陈', shiftDays(now, -1, 16, 0), '客户版报价今天下班前发一下，抄送客户总监'),
    makeMsg(16, 'g-project', '阿远', shiftDays(now, 0, 9, 25), '客户版我在核最后一行税率，内部评审版先给小陈看'),
    makeMsg(7, 'g-project', '老周', shiftDays(now, 0, 9, 30), '报价已发，请查收'),
    makeMsg(17, 'g-project', '小陈', shiftDays(now, 0, 9, 34), '老周你发的是内部版还是客户版？有抄送客户那边吗？'),
    makeMsg(18, 'g-dev', '小陈', shiftDays(now, -1, 14, 0), '@阿远 修订图你准备一下，后天评审要用'),
    makeMsg(8, 'g-dev', '小王', shiftDays(now, 0, 9, 40), '准备修订图这事我来吧'),
    makeMsg(19, 'g-dev', '小林', shiftDays(now, 0, 8, 12), '昨天接口日志还在跑，我整理好发群里'),
    makeMsg(9, 'g-collab', '小李', shiftDays(now, 0, 10, 0), '这个你跟一下，合同条款确认完说一声'),
    makeMsg(10, 'g-project', '小陈', shiftDays(now, -2, 15, 0), '你把合同盖章版扫一下'),
    makeMsg(11, 'g-dev', '小林', shiftDays(now, -2, 11, 0), '数据已经发你邮箱了'),
    makeMsg(12, 'g-project', '小陈', shiftDays(now, -3, 10, 0), '上周的素材库整理一下'),
    makeMsg(13, 'g-collab', '小李', shiftDays(now, 0, 10, 30), '十分钟后开会，你能参加吗'),
    makeMsg(20, 'g-contract', '王总', shiftDays(now, 0, 10, 15), '@阿远 华东大客户框架合同补充条款四小时内定稿盖章，不然下周二签不了'),
    makeMsg(21, 'g-pilot', '赵经理（客户）', shiftDays(now, 0, 11, 5), '请问接口联调排期今天能给准信吗？我们业务方一直在问'),
    makeMsg(22, 'g-design', '林晓', shiftDays(now, 0, 10, 45), '改版终稿切片我明天上午十一点前交出来'),
    makeMsg(14, 'g-project', '系统', shiftDays(now, 0, 8, 0), '你已添加了「项目推进群」', {
      isSystem: true,
    }),
  ];
  // 一条被撤回的关键指派（用于展示引用状态变化）
  list.push(
    makeMsg(15, 'g-collab', '小李', shiftDays(now, -1, 17, 0), '周五前把方案初稿发我', {
      withdrawn: true,
    }),
  );
  return list;
}

function makeTodo(init: Partial<MockTodo> & { id: string; title: string }): MockTodo {
  const now = new Date();
  const defaults: Omit<MockTodo, 'id' | 'title'> = {
    origin: 'assigned',
    ownerKind: 'me',
    status: 'open',
    bucket: 'mine',
    dueHasClock: false,
    urgency: 'normal',
    mustRead: false,
    modelConfirmed: true,
    pinnedNote: false,
    createdAt: utcIso(now),
    updatedAt: utcIso(now),
    lastActionAt: utcIso(now),
    sources: [],
    events: [],
    messageChain: [],
    canUndo: false,
    canReopen: false,
  };
  return { ...defaults, ...init };
}

function buildTodos(): MockTodo[] {
  const now = new Date();
  const list: MockTodo[] = [];

  // S01：昨晚派活 + 改期（两处原话）
  list.push(
    makeTodo({
      id: 't-quote',
      title: '发新版报价',
      groupId: 'g-project',
      groupName: '项目推进群',
      origin: 'assigned',
      ownerKind: 'me',
      ownerName: '阿远',
      dueAtLocal: localIso(
        now.getHours() >= 12 && now.getMinutes() >= 10
          ? shiftDays(now, 0, 12, 0)
          : shiftMinutes(now, -125),
      ),
      dueHasClock: true,
      dueRaw: '明天上午十点前 → 可以延到中午',
      urgency: 'high',
      mustRead: true,
      createdAt: utcIso(shiftDays(now, -1, 21, 40)),
      lastActionAt: utcIso(shiftDays(now, -1, 22, 5)),
      sources: [
        { msgDedupeKey: 's:1001', role: 'primary', quoteText: '@阿远 明天上午十点前发新版报价', sentAtUtc: utcIso(shiftDays(now, -1, 21, 40)) },
        { msgDedupeKey: 's:1002', role: 'reschedule', quoteText: '可以延到中午', sentAtUtc: utcIso(shiftDays(now, -1, 22, 5)) },
      ],
      events: [
        { kind: 'created', at: utcIso(shiftDays(now, -1, 21, 40)), payload: { from: 'read' } },
        { kind: 'reschedule', at: utcIso(shiftDays(now, -1, 22, 5)), payload: { from: '10:00', to: '12:00' } },
      ],
    }),
  );

  // 过期项（已过期 X 小时）
  list.push(
    makeTodo({
      id: 't-overdue',
      title: '把上周会议提到的三条需求整理成需求清单，并同步给设计同学确认排期后再回复项目经理知会',
      groupId: 'g-dev',
      groupName: '开发群',
      origin: 'assigned',
      ownerKind: 'me',
      ownerName: '阿远',
      dueAtLocal: localIso(shiftMinutes(now, -200)),
      dueHasClock: true,
      dueRaw: '昨天 18:00 前',
      createdAt: utcIso(shiftDays(now, -2, 10, 0)),
      lastActionAt: utcIso(shiftDays(now, -2, 10, 0)),
      sources: [
        { msgDedupeKey: 's:1012', role: 'primary', quoteText: '需求清单今天下班前给设计', sentAtUtc: utcIso(shiftDays(now, -2, 10, 0)) },
      ],
      events: [{ kind: 'created', at: utcIso(shiftDays(now, -2, 10, 0)), payload: { from: 'read' } }],
    }),
  );

  // S03：需跟进
  list.push(
    makeTodo({
      id: 't-follow',
      title: '等小林给数据',
      groupId: 'g-dev',
      groupName: '开发群',
      origin: 'followUp',
      ownerKind: 'other',
      ownerName: '小林',
      bucket: 'followUp',
      dueAtLocal: localIso(
        now.getHours() >= 10 && now.getMinutes() >= 10
          ? shiftDays(now, 0, 10, 0)
          : shiftMinutes(now, -185),
      ),
      dueHasClock: true,
      dueRaw: '十点前',
      createdAt: utcIso(shiftDays(now, 0, 8, 20)),
      lastActionAt: utcIso(shiftDays(now, 0, 8, 20)),
      sources: [
        { msgDedupeKey: 's:1004', role: 'primary', quoteText: '十点前给你数据', sentAtUtc: utcIso(shiftDays(now, 0, 8, 20)) },
      ],
      events: [{ kind: 'created', at: utcIso(shiftDays(now, 0, 8, 20)), payload: { from: 'read' } }],
    }),
  );

  // S04：我的承诺
  list.push(
    makeTodo({
      id: 't-promise',
      title: '发会议纪要',
      groupId: 'g-project',
      groupName: '项目推进群',
      origin: 'myPromise',
      ownerKind: 'me',
      ownerName: '阿远',
      dueAtLocal: localIso(shiftDays(now, 1, 9, 0)),
      dueHasClock: true,
      dueRaw: '明天上班前',
      createdAt: utcIso(shiftDays(now, 0, 8, 50)),
      lastActionAt: utcIso(shiftDays(now, 0, 8, 50)),
      sources: [
        { msgDedupeKey: 's:1005', role: 'primary', quoteText: '我明天上班前把会议纪要发出来', sentAtUtc: utcIso(shiftDays(now, 0, 8, 50)) },
      ],
      events: [{ kind: 'created', at: utcIso(shiftDays(now, 0, 8, 50)), payload: { from: 'read' } }],
    }),
  );

  // S06：疑似完成（依据是本人回复）
  list.push(
    makeTodo({
      id: 't-suspect-done',
      title: '发新版报价（客户版）',
      groupId: 'g-project',
      groupName: '项目推进群',
      origin: 'assigned',
      ownerKind: 'me',
      ownerName: '阿远',
      status: 'suspectDone',
      dueAtLocal: localIso(shiftDays(now, 0, 18, 0)),
      dueHasClock: true,
      dueRaw: '今天下班前',
      createdAt: utcIso(shiftDays(now, -1, 16, 0)),
      lastActionAt: utcIso(shiftDays(now, 0, 9, 30)),
      sources: [
        { msgDedupeKey: 's:1006', role: 'primary', quoteText: '客户版报价今天下班前发一下', sentAtUtc: utcIso(shiftDays(now, -1, 16, 0)) },
        { msgDedupeKey: 's:1007', role: 'completion', quoteText: '报价已发，请查收', sentAtUtc: utcIso(shiftDays(now, 0, 9, 30)) },
      ],
      events: [
        { kind: 'created', at: utcIso(shiftDays(now, -1, 16, 0)), payload: { from: 'read' } },
        { kind: 'suspectDone', at: utcIso(shiftDays(now, 0, 9, 30)), payload: { evidence: '本人回复「已发」' } },
      ],
    }),
  );

  // S10：疑似已转派
  list.push(
    makeTodo({
      id: 't-transfer',
      title: '准备修订图',
      groupId: 'g-dev',
      groupName: '开发群',
      origin: 'assigned',
      ownerKind: 'me',
      ownerName: '阿远',
      status: 'suspectTransferred',
      dueAtLocal: localIso(shiftDays(now, 2, 12, 0)),
      dueHasClock: false,
      dueRaw: '后天',
      createdAt: utcIso(shiftDays(now, -1, 14, 0)),
      lastActionAt: utcIso(shiftDays(now, 0, 9, 40)),
      sources: [
        { msgDedupeKey: 's:1018', role: 'primary', quoteText: '@阿远 修订图你准备一下，后天评审要用', sentAtUtc: utcIso(shiftDays(now, -1, 14, 0)) },
        { msgDedupeKey: 's:1008', role: 'transfer', quoteText: '准备修订图这事我来吧', sentAtUtc: utcIso(shiftDays(now, 0, 9, 40)) },
      ],
      events: [
        { kind: 'created', at: utcIso(shiftDays(now, -1, 14, 0)), payload: { from: 'read' } },
        { kind: 'suspectTransferred', at: utcIso(shiftDays(now, 0, 9, 40)), payload: { to: '小王' } },
      ],
    }),
  );

  // 待确认（上下文不清）
  list.push(
    makeTodo({
      id: 't-confirm',
      title: '确认合同条款',
      groupId: 'g-collab',
      groupName: '协作群',
      origin: 'assigned',
      ownerKind: 'unknown',
      status: 'confirmPending',
      bucket: 'confirm',
      dueRaw: '尽快',
      createdAt: utcIso(shiftDays(now, 0, 10, 0)),
      lastActionAt: utcIso(shiftDays(now, 0, 10, 0)),
      modelConfirmed: false,
      confidence: 0.42,
      sources: [
        { msgDedupeKey: 's:1009', role: 'primary', quoteText: '这个你跟一下，合同条款确认完说一声', sentAtUtc: utcIso(shiftDays(now, 0, 10, 0)) },
      ],
      events: [{ kind: 'created', at: utcIso(shiftDays(now, 0, 10, 0)), payload: { from: 'localRule' } }],
    }),
  );

  // 较早（7 天未动）
  list.push(
    makeTodo({
      id: 't-earlier',
      title: '整理素材库',
      groupId: 'g-project',
      groupName: '项目推进群',
      origin: 'assigned',
      ownerKind: 'me',
      ownerName: '阿远',
      bucket: 'earlier',
      createdAt: utcIso(shiftDays(now, -9, 10, 0)),
      lastActionAt: utcIso(shiftDays(now, -9, 10, 0)),
      sources: [
        { msgDedupeKey: 's:1012', role: 'primary', quoteText: '上周的素材库整理一下', sentAtUtc: utcIso(shiftDays(now, -9, 10, 0)) },
      ],
      events: [{ kind: 'created', at: utcIso(shiftDays(now, -9, 10, 0)), payload: { from: 'read' } }],
    }),
  );

  // 已完成（回看入口）
  list.push(
    makeTodo({
      id: 't-done',
      title: '提交上周周报',
      groupId: 'g-project',
      groupName: '项目推进群',
      origin: 'myPromise',
      ownerKind: 'me',
      ownerName: '阿远',
      status: 'done',
      bucket: 'archived',
      doneAt: utcIso(shiftDays(now, -1, 17, 30)),
      createdAt: utcIso(shiftDays(now, -2, 9, 0)),
      lastActionAt: utcIso(shiftDays(now, -1, 17, 30)),
      canUndo: true,
      canReopen: true,
      sources: [
        { msgDedupeKey: 's:1012', role: 'primary', quoteText: '周报今天发一下', sentAtUtc: utcIso(shiftDays(now, -2, 9, 0)) },
      ],
      events: [
        { kind: 'created', at: utcIso(shiftDays(now, -2, 9, 0)), payload: { from: 'read' } },
        { kind: 'complete', at: utcIso(shiftDays(now, -1, 17, 30)), payload: { by: 'user' } },
      ],
    }),
  );

  // 高时效（临时通知卡候选）
  list.push(
    makeTodo({
      id: 't-urgent',
      title: '十分钟后开会，确认是否参加',
      groupId: 'g-collab',
      groupName: '协作群',
      origin: 'assigned',
      ownerKind: 'me',
      ownerName: '小远',
      dueAtLocal: localIso(shiftMinutes(now, 10)),
      dueHasClock: true,
      dueRaw: '十分钟后',
      urgency: 'high',
      mustRead: true,
      createdAt: utcIso(shiftMinutes(now, -3)),
      lastActionAt: utcIso(shiftMinutes(now, -3)),
      sources: [
        { msgDedupeKey: 's:1013', role: 'primary', quoteText: '十分钟后开会，你能参加吗', sentAtUtc: utcIso(shiftMinutes(now, -3)) },
      ],
      events: [{ kind: 'created', at: utcIso(shiftMinutes(now, -3)), payload: { from: 'read' } }],
    }),
  );

  // 大客户合同（阻断下游交付）
  list.push(
    makeTodo({
      id: 't-contract',
      title: '确认华东大客户框架合同补充条款并走盖章',
      groupId: 'g-contract',
      groupName: '大客户华东合同群',
      origin: 'assigned',
      ownerKind: 'me',
      ownerName: '阿远',
      dueAtLocal: localIso(shiftMinutes(now, 240)),
      dueHasClock: true,
      dueRaw: '4 小时内定稿盖章',
      urgency: 'high',
      mustRead: true,
      createdAt: utcIso(shiftDays(now, 0, 10, 15)),
      lastActionAt: utcIso(shiftDays(now, 0, 10, 15)),
      sources: [
        { msgDedupeKey: 's:1020', role: 'primary', quoteText: '@阿远 华东大客户框架合同补充条款四小时内定稿盖章，不然下周二签不了', sentAtUtc: utcIso(shiftDays(now, 0, 10, 15)) },
      ],
      events: [{ kind: 'created', at: utcIso(shiftDays(now, 0, 10, 15)), payload: { from: 'read' } }],
    }),
  );

  // 客户在催
  list.push(
    makeTodo({
      id: 't-client-urge',
      title: '回复标杆客户关于接口联调排期的催问',
      groupId: 'g-pilot',
      groupName: '标杆客户试点群',
      origin: 'assigned',
      ownerKind: 'me',
      ownerName: '阿远',
      dueAtLocal: localIso(shiftMinutes(now, 95)),
      dueHasClock: true,
      dueRaw: '今天给准信',
      urgency: 'high',
      createdAt: utcIso(shiftDays(now, 0, 11, 5)),
      lastActionAt: utcIso(shiftDays(now, 0, 11, 5)),
      sources: [
        { msgDedupeKey: 's:1021', role: 'primary', quoteText: '请问接口联调排期今天能给准信吗？我们业务方一直在问', sentAtUtc: utcIso(shiftDays(now, 0, 11, 5)) },
      ],
      events: [{ kind: 'created', at: utcIso(shiftDays(now, 0, 11, 5)), payload: { from: 'read' } }],
    }),
  );

  // 额外需跟进：视觉交付评审群
  list.push(
    makeTodo({
      id: 't-design-follow',
      title: '等林晓交付改版终稿切片',
      groupId: 'g-design',
      groupName: '视觉交付评审群',
      origin: 'followUp',
      ownerKind: 'other',
      ownerName: '林晓',
      bucket: 'followUp',
      dueAtLocal: localIso(shiftDays(now, 1, 11, 0)),
      dueHasClock: true,
      dueRaw: '明天上午十一点前',
      createdAt: utcIso(shiftDays(now, 0, 10, 45)),
      lastActionAt: utcIso(shiftDays(now, 0, 10, 45)),
      sources: [
        { msgDedupeKey: 's:1022', role: 'primary', quoteText: '改版终稿切片我明天上午十一点前交出来', sentAtUtc: utcIso(shiftDays(now, 0, 10, 45)) },
      ],
      events: [{ kind: 'created', at: utcIso(shiftDays(now, 0, 10, 45)), payload: { from: 'read' } }],
    }),
  );

  return list;
}

/** 配置持久化键（浏览器内模拟「关闭后从 cfg.onboardStep 续做」） */
const CFG_KEY = 'wepulse.mock.cfg';
const REVIEW_KEY = 'wepulse.mock.review';

function persistCfg(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(CFG_KEY, JSON.stringify({ ...cfg, groups }));
  } catch {
    /* 存不下就算了，不影响本窗口 */
  }
}

function loadPersistedCfg(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(CFG_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as Partial<ConfigView> & { groups?: GroupView[] };
    cfg = { ...cfg, ...saved, advanced: { ...cfg.advanced, ...saved.advanced } };
    // 旧版 mock 用假占位地址，迁移到与真机预置一致的团队默认地址，避免界面展示 .invalid 让人困惑
    if (cfg.advanced.baseUrl.includes('example.invalid')) {
      cfg.advanced = { ...cfg.advanced, baseUrl: 'https://aiping.cn/api/v1', model: 'Hy4-Flash' };
    }
    if (Array.isArray(saved.groups) && saved.groups.length > 0) {
      groups = saved.groups;
      cfg = { ...cfg, groups };
    }
  } catch {
    /* 读不到就按默认值 */
  }
}

function reset(clearPersisted = false): void {
  scenario = readScenario();
  groups = buildGroups().map(group => ({ ...group, kind: 'group' }));
  groups.push({ id: 'demo_lin', name: '林晓 · 设计', kind: 'private', selected: false,
    paused: false, policy: 'all', myAliases: [] });
  articles = articleSamples(nowIso());
  detached = scenario === 'detached';
  panelVisible = scenario === 'panel' || scenario === 'articles';
  messages = buildMessages();
  todos = buildTodos();
  todos.unshift(makeTodo({ id: 't-private', groupId: 'demo_lin', groupName: '林晓',
    conversationType: 'private', title: '把评审原型发给林晓', origin: 'myPromise', ownerKind: 'me',
    dueHasClock: true, dueAtLocal: localIso(shiftDays(new Date(), 0, 18, 0)),
    createdAt: nowIso(), lastActionAt: nowIso() }));
  if (scenario === 'empty') {
    // 空清单场景：用于验证「细条 → 悬停 200ms → 胶囊 → 点击 → 面板」
    todos = [];
  }
  rules = [];
  keyPresent = scenario !== 'nokey';
  keyFromEnv = scenario === 'envkey';
  lastTestResult = undefined;
  notifyPaused = false;
  notifyUntil = undefined;
  forcedIslandState = null;
  firstReadDone = false;
  customStorageRoot = undefined;
  readTimers.forEach((t) => clearTimeout(t));
  readTimers = [];
  currentRunId = null;
  readState = { running: false, totalGroups: 0, doneGroups: 0, perGroup: [], pendingAnalysis: 0 };
  cfg = defaultCfg(groups);
  if (['panel', 'articles', 'toast', 'detached'].includes(scenario)) cfg.onboardDone = true;
  if (clearPersisted) {
    resetPmStore();
    try {
      localStorage.removeItem(REVIEW_KEY);
      ignoredReplies.clear();
      localStorage?.removeItem(CFG_KEY);
    } catch {
      /* 忽略 */
    }
  } else {
    loadPersistedCfg();
    try {
      const cache = JSON.parse(localStorage.getItem(REVIEW_KEY) || '{}');
      if (scenario !== 'empty') {
        if (Array.isArray(cache.saved)) todos.unshift(...cache.saved);
        if (Array.isArray(cache.ignored)) cache.ignored.forEach((id: number) => ignoredReplies.add(id));
      }
    } catch { /* 仅用于模拟窗口跳转 */ }
  }
  const followTodo = todos.find((t) => t.id === 't-follow');
  seedTodoMetaIfAbsent({
    't-quote': {
      versionTag: '内部评审版',
      originalDueAt: localIso(shiftDays(new Date(), 0, 10, 0)),
    },
    't-suspect-done': {
      versionTag: '客户版',
      clientUrgent: true,
      evidenceUncertain: '老周说「报价已发，请查收」，未写明是哪一版、发给谁，客户版待核实',
    },
    't-transfer': {
      suggestedAssignee: '小王',
    },
    't-follow': {
      originalDueAt: followTodo?.dueAtLocal,
    },
    't-contract': {
      blocking: { active: true, reason: '挡住下周二正式签约与首期回款' },
      clientUrgent: true,
    },
    't-client-urge': {
      clientUrgent: true,
    },
  });
  refreshAll();
}

// ---------------------------------------------------------------------------
// 派生计算（bucket / 过期 / 计数 / IslandView）
// ---------------------------------------------------------------------------

const ACTIVE_STATUSES: readonly TodoStatus[] = ['open', 'confirmPending', 'suspectDone', 'suspectTransferred'];

function isActive(t: MockTodo): boolean {
  return ACTIVE_STATUSES.includes(t.status);
}

function overdueMinutesOf(t: MockTodo, now: Date): number | undefined {
  if (!isActive(t) || !t.dueAtLocal) return undefined;
  const d = parseLocal(t.dueAtLocal);
  if (!d) return undefined;
  const diff = now.getTime() - d.getTime();
  if (diff <= 0) return undefined;
  return Math.floor(diff / 60_000);
}

/** 由 status / due / origin 派生 bucket（不冗余存储） */
function bucketOf(t: MockTodo, now: Date): Bucket {
  if (t.status === 'done' || t.status === 'closed' || t.status === 'rejected' || t.status === 'archived') {
    return 'archived';
  }
  if (t.status === 'confirmPending' || t.ownerKind === 'unknown') {
    return 'confirm';
  }
  if (t.origin === 'followUp' || t.ownerKind === 'other') {
    return 'followUp';
  }
  // 无截止时间且 7 天未动 → 较早
  if (!t.dueAtLocal) {
    const last = parseLocal(t.lastActionAt);
    if (last && now.getTime() - last.getTime() > 7 * 24 * 3600_000) {
      return 'earlier';
    }
  }
  return 'mine';
}

/** 排序键：过期(0) → 今天有钟点(1) → 有日期(2) → 时间未知(3) → 较早(4) */
function sortKeyOf(t: MockTodo, now: Date): number {
  if (t.bucket === 'earlier') return 4;
  if (overdueMinutesOf(t, now) !== undefined) return 0;
  if (!t.dueAtLocal) return 3;
  const d = parseLocal(t.dueAtLocal);
  if (!d) return 3;
  const today = startOfToday(now).getTime();
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  if (dayStart === today && t.dueHasClock) return 1;
  return 2;
}

function decorate(t: MockTodo, now: Date): MockTodo {
  const overdue = overdueMinutesOf(t, now);
  const next: MockTodo = { ...t };
  next.bucket = bucketOf(t, now);
  if (overdue !== undefined) {
    next.overdueMinutes = overdue;
  } else {
    delete next.overdueMinutes;
  }
  // 详情里的原话链
  const keys = new Set(t.sources.map((s) => s.msgDedupeKey));
  const chain = messages.filter((m) => keys.has(m.dedupeKey));
  next.messageChain = chain.map((m) => ({
    id: m.id,
    senderName: m.senderName,
    sentAtLocal: m.sentAtLocal,
    text: m.text,
    textDecoded: m.textDecoded,
    isSystem: m.isSystem,
    withdrawn: m.withdrawn,
  }));
  next.canUndo = t.status === 'done' || t.status === 'closed';
  next.canReopen = t.status === 'done' || t.status === 'closed' || t.status === 'rejected';
  return next;
}

function countsOf(list: MockTodo[]): Record<Bucket, number> {
  const counts: Record<Bucket, number> = { mine: 0, followUp: 0, confirm: 0, earlier: 0, archived: 0 };
  list.forEach((t) => {
    counts[t.bucket] += 1;
  });
  return counts;
}

function activeTodos(): MockTodo[] {
  return todos.filter(isActive);
}

function islandViewOf(): IslandView {
  const now = new Date();
  const active = activeTodos();
  const overdueCount = active.filter((t) => overdueMinutesOf(t, now) !== undefined).length;
  const counts = countsOf(todos);
  const conn = scenarioConn(scenario);
  const priorityInput = {
    conn,
    overdueCount,
    reading: readState.running,
    pendingCount: active.length,
    topTitle: active[0]?.title,
    paused: notifyPaused,
    modelPending: readState.pendingAnalysis,
  };
  const state = forcedIslandState ?? deriveRestState(priorityInput);
  return {
    state,
    anchor: cfg.display.anchor,
    pendingCount: active.length,
    mineCount: counts.mine,
    followUpCount: counts.followUp,
    confirmCount: counts.confirm,
    overdueCount,
    reading: readState.running,
    paused: notifyPaused,
    modelPending: readState.pendingAnalysis,
    conn,
    topPriority: pickTopPriority(priorityInput),
  };
}

function refreshMessagesHasTodo(): void {
  const used = new Set<string>();
  todos.forEach((t) => t.sources.forEach((s) => used.add(s.msgDedupeKey)));
  messages.forEach((m) => {
    m.hasTodo = used.has(m.dedupeKey);
    m.todos = todos
      .filter((t) => t.sources.some((s) => s.msgDedupeKey === m.dedupeKey))
      .map((t) => ({ id: t.id, title: t.title }));
  });
}

function refreshAll(): void {
  const now = new Date();
  todos = todos.map((t) => decorate(t, now));
  todos.sort((a, b) => {
    const ka = sortKeyOf(a, now);
    const kb = sortKeyOf(b, now);
    if (ka !== kb) return ka - kb;
    const da = parseLocal(a.dueAtLocal)?.getTime() ?? Number.MAX_SAFE_INTEGER;
    const db = parseLocal(b.dueAtLocal)?.getTime() ?? Number.MAX_SAFE_INTEGER;
    if (da !== db) return da - db;
    return a.createdAt.localeCompare(b.createdAt);
  });
  refreshMessagesHasTodo();
  cfg = { ...cfg, groups };
}

function emitTodosChanged(reason: string, changedIds: string[]): void {
  refreshAll();
  saveReview();
  emit('wp://todos-changed', {
    reason,
    changedIds,
    counts: countsOf(todos),
  });
  emit('wp://island-view', islandViewOf());
}

function emitIslandView(): void {
  emit('wp://island-view', islandViewOf());
}

// ---------------------------------------------------------------------------
// 读取模拟
// ---------------------------------------------------------------------------

function clearReadTimers(): void {
  readTimers.forEach((t) => clearTimeout(t));
  readTimers = [];
}

function startRead(args: CommandArgs<'read_start'>): { runId: string } {
  if (readState.running && currentRunId) {
    return { runId: currentRunId };
  }
  const runId = nextId('run');
  currentRunId = runId;
  const targets = groups.filter(
    (g) => g.selected && !g.paused && (!args.groupIds || args.groupIds.includes(g.id)),
  );
  readState = {
    running: true,
    runId,
    trigger: args.trigger,
    startedAt: nowIso(),
    totalGroups: targets.length,
    doneGroups: 0,
    perGroup: targets.map((g) => ({
      groupId: g.id,
      groupName: g.name,
      phase: 'queued',
      inserted: 0,
      skipped: 0,
    })),
    pendingAnalysis: readState.pendingAnalysis,
  };
  emitIslandView();

  const phases: GroupProgress['phase'][] = ['snapshot', 'decrypt', 'extract', 'persist', 'analyze', 'done'];
  const stepMs = 260;
  let tick = 0;

  targets.forEach((g, gi) => {
    phases.forEach((phase, pi) => {
      const timer = setTimeout(() => {
        const entry = readState.perGroup[gi];
        if (!entry) return;
        entry.phase = phase;
        entry.totalMessages = 1200;
        entry.analyzedMessages = phase === 'done' ? 1200 : phase === 'analyze' ? 800 : 0;
        entry.totalBatches = 3;
        entry.currentBatch = phase === 'done' ? 3 : phase === 'analyze' ? 2 : 0;
        if (phase === 'persist') {
          entry.inserted = 3;
          entry.skipped = 1;
          entry.readTo = localIso(new Date());
        }
        if (phase === 'done') {
          readState.doneGroups += 1;
          const cov = g.coverage;
          if (cov) {
            cov.coveredTo = localIso(new Date());
            cov.lastOkAt = nowIso();
          }
        }
        emit('wp://read-progress', {
          runId,
          perGroup: readState.perGroup,
          doneGroups: readState.doneGroups,
          totalGroups: readState.totalGroups,
        });
      }, (gi * phases.length + pi + 1) * stepMs);
      readTimers.push(timer);
    });
  });

  tick = targets.length * phases.length * stepMs + 200;
  const finishTimer = setTimeout(() => {
    finishRead(runId, args);
  }, tick);
  readTimers.push(finishTimer);

  return { runId };
}

function finishRead(runId: string, args: CommandArgs<'read_start'>): void {
  const degraded = analysisDegraded(scenario);
  const inserted = readState.perGroup.reduce((acc, g) => acc + g.inserted, 0);
  const changed: string[] = [];

  // 首次读取：生成按天分布的旧事项（用于「按天折叠 + 归档今天之前的」）
  if (!firstReadDone && args.from) {
    firstReadDone = true;
    const now = new Date();
    const oldTitles = [
      '补一版上周的会议纪要',
      '把合同盖章版扫一下',
      '回复客户关于账期的问题',
      '整理素材库',
    ];
    oldTitles.forEach((title, i) => {
      const day = -(i % 3) - 1;
      const created = shiftDays(now, day, 10, 0);
      const t = makeTodo({
        id: nextId('t'),
        title,
        groupId: 'g-project',
        groupName: '项目推进群',
        origin: 'assigned',
        ownerKind: 'me',
        ownerName: '阿远',
        createdAt: utcIso(created),
        lastActionAt: utcIso(created),
        sources: [
          {
            msgDedupeKey: 's:1010',
            role: 'primary',
            quoteText: '你把合同盖章版扫一下',
            sentAtUtc: utcIso(created),
          },
        ],
        events: [{ kind: 'created', at: utcIso(created), payload: { from: 'firstRead' } }],
      });
      todos.push(t);
      changed.push(t.id);
    });
  }

  if (args.trigger === 'backfill' && args.groupIds?.includes('g-dev')) {
    const dev = groups.find((g) => g.id === 'g-dev');
    if (dev?.coverage?.gaps.length) {
      dev.coverage.gaps = dev.coverage.gaps.map((gap) => ({
        ...gap,
        reason: '已补查：本机缺少这段聊天记录，请直接在微信「开发群」核对',
      }));
    }
    readState = { ...readState, running: false };
    currentRunId = null;
    emit('wp://read-finished', { runId, ok: true, gaps: 1, inserted: 0 });
    emit('wp://coverage-changed', { groups: ['g-dev'] });
    return;
  }

  // 识别：正常场景生成一条新待办；降级场景进入待分析 + 本地规则
  if (degraded) {
    readState.pendingAnalysis += 4;
    const local = makeTodo({
      id: nextId('t'),
      title: '发新版报价（补充说明）',
      groupId: 'g-project',
      groupName: '项目推进群',
      origin: 'assigned',
      ownerKind: 'me',
      ownerName: '阿远',
      dueAtLocal: localIso(shiftDays(new Date(), 0, 18, 0)),
      dueHasClock: true,
      dueRaw: '今天下班前',
      modelConfirmed: false,
      confidence: 0.5,
      sources: [
        {
          msgDedupeKey: 's:1001',
          role: 'primary',
          quoteText: '@阿远 明天上午十点前发新版报价',
          sentAtUtc: nowIso(),
        },
      ],
      events: [{ kind: 'created', at: nowIso(), payload: { from: 'localRule' } }],
    });
    todos.push(local);
    changed.push(local.id);
    emit('wp://conn-changed', {
      conn: scenarioConn(scenario),
      reason: makeAppError(scenario === 'nokey' ? 'MODEL_NO_KEY' : 'MODEL_BALANCE'),
    });
  } else {
    const created = makeTodo({
      id: nextId('t'),
      title: '把报价单里的税点再核一遍',
      groupId: 'g-project',
      groupName: '项目推进群',
      origin: 'assigned',
      ownerKind: 'me',
      ownerName: '阿远',
      dueAtLocal: localIso(shiftDays(new Date(), 1, 12, 0)),
      dueHasClock: true,
      dueRaw: '明天中午',
      sources: [
        {
          msgDedupeKey: 's:1002',
          role: 'primary',
          quoteText: '可以延到中午',
          sentAtUtc: nowIso(),
        },
      ],
      events: [{ kind: 'created', at: nowIso(), payload: { from: 'read' } }],
    });
    todos.push(created);
    changed.push(created.id);
    cfg = {
      ...cfg,
      usage: {
        ...cfg.usage,
        todayCalls: cfg.usage.todayCalls + 1,
        monthCalls: cfg.usage.monthCalls + 1,
        todayEstMicro: cfg.usage.todayEstMicro + 3_000,
        monthEstMicro: cfg.usage.monthEstMicro + 3_000,
      },
    };
    emit('wp://usage-changed', {
      todayCalls: cfg.usage.todayCalls,
      monthCalls: cfg.usage.monthCalls,
      pendingAnalysis: readState.pendingAnalysis,
    });
  }

  readState = { ...readState, running: false };
  currentRunId = null;
  emit('wp://read-finished', { runId, ok: true, gaps: 1, inserted });
  emit('wp://coverage-changed', { groups: groups.filter((g) => g.selected).map((g) => g.id) });
  emitTodosChanged('read', changed);

  // 高时效提醒 → 临时通知卡
  const urgent = todos.find((t) => t.urgency === 'high' && isActive(t));
  if (urgent && cfg.reminders.highUrgencyCard && !notifyPaused) {
    const timer = setTimeout(() => {
      emit('wp://toast', {
        todoId: urgent.id,
        title: urgent.title,
        dueText: urgent.dueAtLocal ?? undefined,
        urgency: urgent.urgency,
      });
    }, 400);
    readTimers.push(timer);
  }
}

// ---------------------------------------------------------------------------
// 命令实现
// ---------------------------------------------------------------------------

function toItem(t: MockTodo): TodoItem {
  const { events: _e, messageChain: _m, canUndo: _u, canReopen: _r, lastActionAt: _l, prevStatus: _p, closedReason: _c, ...rest } = t;
  return rest;
}

function toDetail(t: MockTodo): TodoDetail {
  const { lastActionAt: _l, prevStatus: _p, closedReason: _c, ...rest } = t;
  return rest;
}

function findTodo(id: string): MockTodo {
  const t = todos.find((x) => x.id === id);
  if (!t) {
    throw makeAppError('NOT_FOUND', `todo ${id}`);
  }
  return t;
}

function pushEvent(t: MockTodo, kind: string, payload: unknown = {}): void {
  t.events = [...t.events, { kind, at: nowIso(), payload }];
  t.updatedAt = nowIso();
  t.lastActionAt = nowIso();
}

function titleNormalized(title: string): string {
  return title.replace(/[\s\p{P}]/gu, '').toLowerCase();
}

function dedupeHashOf(groupId: string | undefined, ownerKind: string, title: string): string {
  return `${groupId ?? ''}|${ownerKind}|${titleNormalized(title)}`;
}

function emitFor(t: MockTodo, reason: string): void {
  emitTodosChanged(reason, [t.id]);
}

function saveReview(): void {
  try {
    localStorage.setItem(REVIEW_KEY, JSON.stringify({
      saved: todos.filter(t => t.id.startsWith('review-')), ignored: [...ignoredReplies],
    }));
  } catch { /* 受限浏览器中仅保留当前页状态 */ }
}

let loginStartup = false;
function findArticle(url: string) {
  const item = articles.find(a => a.url === url);
  if (!item) throw makeAppError('NOT_FOUND');
  return item;
}

let demoAlerts:import('./contract').MessageAlerts={enabled:false,only:false,groups:[],
  mute:{groupValue:null,notifyMuted:false,pushMuted:false,notifyExceptions:[],pushExceptions:[]}};
let demoLocked=false;
let demoPassword='';
const savedLibraryMessages = new Set<number>();
function visibleMessages() {
  const allowed = new Set(groups.filter(g => g.selected && !g.paused && !['paused','intelOnly'].includes(g.policy)).map(g => g.id));
  return messages.filter(m => allowed.has(m.groupId))
    .sort((a,b) => b.sentAtUtc.localeCompare(a.sentAtUtc) || b.id-a.id);
}

const handlers: { [K in CommandName]: (args: CommandArgs<K>) => CommandResult<K> | Promise<CommandResult<K>> } = {
  startup_preference: ({ enabled }) => {
    if (enabled !== undefined) loginStartup = enabled;
    return loginStartup ? 'enabled' : 'disabled';
  },
  cfg_get: () => {
    refreshAll();
    return viewCfg();
  },

  cfg_patch: (args) => {
    const patch: ConfigPatch = args.patch;
    if (patch.onboardStep !== undefined) {
      if (patch.onboardStep < 0 || patch.onboardStep > 5) {
        throw makeAppError('INVALID_ARG', 'onboardStep 越界');
      }
      cfg.onboardStep = patch.onboardStep;
    }
    if (patch.onboardDone !== undefined) cfg.onboardDone = patch.onboardDone;
    if (patch.localList !== undefined) cfg.localList = patch.localList;
    if (patch.read) cfg.read = { ...cfg.read, ...patch.read };
    if (patch.identity) cfg.identity = { ...cfg.identity, ...patch.identity };
    if (patch.reminders) cfg.reminders = { ...cfg.reminders, ...patch.reminders };
    if (patch.display) cfg.display = { ...cfg.display, ...patch.display };
    if (patch.privacy) cfg.privacy = { ...cfg.privacy, ...patch.privacy };
    if (patch.advanced) {
      const baseUrl = (patch.advanced.baseUrl ?? cfg.advanced.baseUrl).trim().replace(/\/+$/, '');
      const model = (patch.advanced.model ?? cfg.advanced.model).trim();
      const protocol = patch.advanced.protocol ?? cfg.advanced.protocol ?? 'chat';
      const changed = baseUrl !== cfg.advanced.baseUrl.replace(/\/+$/, '') || protocol !== (cfg.advanced.protocol ?? 'chat');
      if (changed || model !== cfg.advanced.model) lastTestResult = undefined;
      if (changed) {
        cfg.privacy = { ...cfg.privacy, modelNoticeAccepted: false };
        keyPresent = false;
      }
      const defaultUpdateUrl = cfg.advanced.defaultUpdateUrl ?? 'https://moonzj.com/wepulse/latest.json';
      const nextUpdateUrl = patch.advanced.updateUrl !== undefined
        ? (patch.advanced.updateUrl.trim() || defaultUpdateUrl)
        : (cfg.advanced.updateUrl ?? defaultUpdateUrl);
      const nextIgnored = patch.advanced.updateIgnoredVersion !== undefined
        ? (patch.advanced.updateIgnoredVersion.trim() || undefined)
        : cfg.advanced.updateIgnoredVersion;
      cfg.advanced = {
        ...cfg.advanced,
        protocol,
        baseUrl,
        model,
        updateUrl: nextUpdateUrl,
        defaultUpdateUrl,
        updateIgnoredVersion: nextIgnored,
      };
    }
    if (patch.usage) {
      const usage = { ...cfg.usage };
      if (patch.usage.capDailyCalls !== undefined) usage.capDailyCalls = patch.usage.capDailyCalls;
      if (patch.usage.capMonthlyCalls !== undefined) usage.capMonthlyCalls = patch.usage.capMonthlyCalls;
      cfg.usage = usage;
    }
    if (patch.onboardStep !== undefined) {
      emit('wp://onboard-step', { step: cfg.onboardStep });
    }
    persistCfg();
    emitIslandView();
    return viewCfg();
  },

  app_info: () => ({
    version: '0.2.1',
    wxVersion: cfg.account?.wxVersion,
    winVersion: 'Windows 11 (mock)',
    mode: cfg.display.mode,
    firstRun: !cfg.onboardDone,
  }),

  update_check: (args) => {
    const endpoint = cfg.advanced.updateUrl ?? 'https://moonzj.com/wepulse/latest.json';
    const hasMockUpdate = scenario === 'update' || new URLSearchParams(window.location.search).get('update') === '1';
    if (!hasMockUpdate) {
      return {
        currentVersion: '0.2.1',
        available: false,
        ignored: false,
        endpoint,
      };
    }
    const nextVersion = '0.2.2';
    const ignored = !args.manual && cfg.advanced.updateIgnoredVersion === nextVersion;
    return {
      currentVersion: '0.2.1',
      available: true,
      version: nextVersion,
      date: '2026-12-22T12:00:00Z',
      body: '1. 安装包瘦身至约 6 MB\n2. 新增应用内一键可选更新',
      ignored,
      endpoint,
    };
  },

  update_install: async () => {
    const total = 6_600_000;
    for (const ratio of [0.25, 0.65, 1]) {
      emit('wp://update-progress', { phase: 'downloading', downloaded: Math.round(total * ratio), total });
      await new Promise((r) => setTimeout(r, 120));
    }
    emit('wp://update-progress', { phase: 'installing', downloaded: total, total });
  },

  wx_detect: () => {
    if (['multiwx', 'stoppedwx', 'uninstalledwx'].includes(scenario)) {
      const installed = scenario !== 'uninstalledwx';
      return {
        available: false, installed, clientRunning: scenario === 'multiwx',
        accountCount: scenario === 'multiwx' ? 2 : installed ? 1 : 0, accountVerified: false,
        storageRoot: installed ? customStorageRoot ?? 'D:\\Documents\\xwechat_files' : undefined,
        wxVersion: installed ? '4.2.1.53' : undefined,
        hasLocalRecord: false, reason: scenarioWxError(scenario), needPathSetup: !installed,
      };
    }
    // needpath 场景：找不到聊天记录存放位置 → 展示路径配置指引
    if (scenarioNeedsPath(scenario) && customStorageRoot === undefined) {
      return {
        available: false,
        wxVersion: cfg.account?.wxVersion,
        accountMasked: undefined,
        storageRoot: undefined,
        hasLocalRecord: false,
        lastOkReadAt: undefined,
        reason: makeAppError('WX_NO_LOCAL_RECORD', 'mock: 需要指定存储位置'),
        needPathSetup: true,
        hint: '找到了电脑上的微信，但还没找到聊天记录存放在哪里。去微信的「设置」→「账号与存储」→「存储位置」看路径，再点「选择文件夹」。',
      };
    }
    if (scenario === 'unreadable') {
      return {
        installed: true, clientRunning: true, accountCount: 1, accountVerified: false,
        available: false, wxVersion: cfg.account?.wxVersion, accountMasked: cfg.account?.maskedId,
        storageRoot: customStorageRoot ?? 'D:\\Documents\\xwechat_files',
        hasLocalRecord: false, reason: makeAppError('WX_KEY_UNAVAILABLE'), needPathSetup: false,
      };
    }
    // notlogged 场景：数据根已找到，但里面还没有帐号目录（成员没登录微信）
    if (scenario === 'notlogged') {
      return {
        available: false,
        wxVersion: cfg.account?.wxVersion,
        accountMasked: undefined,
        storageRoot: 'D:\\Tencent\\Weixin\\xwechat_files',
        hasLocalRecord: false,
        lastOkReadAt: undefined,
        reason: makeAppError('WX_NOT_LOGGED_IN', 'mock: 数据根在，但无帐号目录'),
        needPathSetup: false,
        hint: '位置没问题，只是微信还没登录。',
      };
    }
    const reason = scenarioWxError(scenario);
    const available = reason === undefined;
    return {
      available, installed: true, clientRunning: true, accountVerified: available,
      accountCount: available ? 1 : undefined,
      wxVersion: available ? cfg.account?.wxVersion : undefined,
      accountMasked: available ? cfg.account?.maskedId : undefined,
      storageRoot: available ? (customStorageRoot ?? 'D:\\Tencent\\Weixin\\xwechat_files') : undefined,
      hasLocalRecord: available,
      lastOkReadAt: cfg.account?.lastOkReadAt,
      reason,
      needPathSetup: false,
    };
  },

  wx_set_storage_root: (args) => {
    const path = (args.path ?? '').trim();
    // 空串 = 清除手动指定、回到自动探测
    if (path.length === 0) {
      customStorageRoot = undefined;
      emitIslandView();
      return undefined;
    }
    const lower = path.toLowerCase();
    if (!/^[A-Za-z]:[\\/]/.test(path) && !path.startsWith('/')) {
      throw makeAppError('INVALID_ARG', 'mock: 路径形状不对');
    }
    // 目录不存在 → NOT_FOUND（先判存在性，再判里面有没有聊天记录）
    if (lower.includes('不存在') || lower.includes('missing')) {
      throw makeAppError('NOT_FOUND', '找不到这个文件夹');
    }
    // mock 约定：路径里必须带 xwechat_files（或其父目录 Documents），
    // 否则视为「目录存在但里面没有 xwechat_files」→ INVALID_ARG
    if (!lower.includes('xwechat_files') && !lower.includes('documents')) {
      throw makeAppError('INVALID_ARG', '这个文件夹里没有聊天记录');
    }
    customStorageRoot = path;
    emitIslandView();
    return undefined;
  },

  key_status: () => ({ present: keyPresent, lastResult: lastTestResult }),

  key_test_and_save: (args) => {
    if (args.baseUrl !== cfg.advanced.baseUrl || args.model !== cfg.advanced.model || args.protocol !== (cfg.advanced.protocol ?? 'chat')) {
      throw makeAppError('CANCELLED', '模型配置已变更，请重新核对服务。');
    }
    const secret = (args.secret ?? '').trim();
    let result: TestResult;
    if (secret.length === 0) {
      result = { ok: false, kind: 'auth', message: '密钥不对', nextAction: '重新复制密钥后再试' };
    } else if (secret.includes('bad')) {
      result = { ok: false, kind: 'auth', message: '密钥不对', nextAction: '重新复制密钥后再试' };
    } else if (secret.includes('poor')) {
      result = { ok: false, kind: 'balance', message: '余额不足', nextAction: '充值后点「重试」' };
    } else if (secret.includes('offline')) {
      result = { ok: false, kind: 'network', message: '网络不通', nextAction: '检查网络后点「重试」' };
    } else if (secret.includes('model')) {
      result = { ok: false, kind: 'badModel', message: '当前识别服务不可用', nextAction: '复制诊断信息发给管理员' };
    } else {
      result = {
        ok: true,
        kind: 'ok',
        message: '可以使用',
        nextAction: '继续下一步',
        latencyMs: 320,
        model: cfg.advanced.model,
      };
    }
    lastTestResult = result;
    if (result.ok) keyPresent = true;
    emit('wp://conn-changed', { conn: result.ok && !scenarioWxError(scenario) ? 'ok' : scenarioConn(scenario) });
    emitIslandView();
    return result;
  },

  key_clear: () => {
    keyPresent = keyFromEnv;
    lastTestResult = undefined;
    emitIslandView();
    return undefined;
  },

  groups_discover: () => {
    const reason = scenarioWxError(scenario);
    if (reason) {
      // 读不到时返回上次缓存（设计文档约定），不抛错
      return groups;
    }
    return groups;
  },

  groups_list: () => groups,

  groups_apply: (args) => {
    args.selections.forEach((sel) => {
      const g = groups.find((x) => x.id === sel.groupId);
      if (!g) {
        throw makeAppError('INVALID_ARG', `未知群 ${sel.groupId}`);
      }
      if (sel.selected !== undefined) g.selected = sel.selected;
      if (sel.paused !== undefined) g.paused = sel.paused;
      if (sel.policy !== undefined) g.policy = sel.policy;
      if (sel.myAliases !== undefined) g.myAliases = sel.myAliases;
      if (g.paused && sel.policy === undefined) g.policy = 'paused';
      if (!g.paused && g.policy === 'paused') g.policy = 'all';
    });
    cfg = { ...cfg, groups };
    persistCfg();
    emit('wp://coverage-changed', { groups: groups.map((g) => g.id) });
    emitIslandView();
    return groups;
  },

  groups_purge_preview: (args) => {
    const g = groups.find((x) => x.id === args.groupId);
    if (!g) throw makeAppError('NOT_FOUND', args.groupId);
    const groupTodos = todos.filter((t) => t.groupId === args.groupId);
    const groupMsgs = messages.filter((m) => m.groupId === args.groupId);
    const preview: PurgePreview = {
      todos: groupTodos.length,
      messages: groupMsgs.length,
      gaps: g.coverage?.gaps.length ?? 0,
      runs: 3,
    };
    return preview;
  },

  groups_remove: (args) => {
    const g = groups.find((x) => x.id === args.groupId);
    if (!g) throw makeAppError('NOT_FOUND', args.groupId);
    const removedTodos = todos.filter((t) => t.groupId === args.groupId);
    const removedMsgs = messages.filter((m) => m.groupId === args.groupId);
    let purgedTodos = 0;
    let purgedMessages = 0;

    if (args.purge === 'all') {
      purgedTodos = removedTodos.length;
      purgedMessages = removedMsgs.length;
      todos = todos.filter((t) => t.groupId !== args.groupId);
      messages = messages.filter((m) => m.groupId !== args.groupId);
    } else if (args.purge === 'derived') {
      purgedMessages = removedMsgs.length;
      messages = messages.filter((m) => m.groupId !== args.groupId);
      // 保留手工待办，清除自动识别待办
      const auto = removedTodos.filter((t) => t.origin !== 'manual');
      purgedTodos = auto.length;
      todos = todos.filter((t) => t.groupId !== args.groupId || t.origin === 'manual');
    }

    groups = groups.filter((x) => x.id !== args.groupId);
    cfg = { ...cfg, groups };
    persistCfg();
    emit('wp://coverage-changed', { groups: groups.map((x) => x.id) });
    emitTodosChanged('groupRemoved', removedTodos.map((t) => t.id));
    return { removed: true, purged: { todos: purgedTodos, messages: purgedMessages } };
  },

  read_start: (args) => {
    const reason = scenarioWxError(scenario);
    if (reason) {
      emit('wp://conn-changed', { conn: scenarioConn(scenario), reason });
      throw reason;
    }
    return startRead(args);
  },

  read_cancel: (args) => {
    if (!currentRunId || args.runId !== currentRunId) {
      throw makeAppError('NOT_FOUND', args.runId);
    }
    clearReadTimers();
    readState = { ...readState, running: false };
    currentRunId = null;
    emitIslandView();
    return undefined;
  },

  read_state: () => readState,

  coverage_list: () => {
    const list: CoverageView[] = groups
      .filter((g) => g.coverage !== undefined)
      .map((g) => g.coverage as CoverageView);
    return list;
  },

  chat_file: (args) => {
    if (args.op !== 'status') throw makeAppError('INVALID_ARG', '请在 Windows 应用中选择文件');
    return { status:{group:null,alias:null,changed:null,checked:null,problem:null,added:0}, batch:null,token:null };
  },
  backup_transfer: () => { throw makeAppError('INVALID_ARG', '请在 Windows 应用中操作备份'); },
  import_fixture: (args) => {
    if (!args.path || !args.path.toLowerCase().endsWith('.json')) {
      throw makeAppError('INVALID_ARG', '字段 path：需要 .json 文件');
    }
    return { runId: nextId('run'), count: 0 };
  },

  todo_list: (args) => {
    refreshAll();
    let list = todos;
    if (args.bucket) {
      list = list.filter((t) => t.bucket === args.bucket);
    }
    if (!args.includeDone) {
      list = list.filter((t) => t.bucket !== 'archived');
    }
    const total = list.length;
    const offset = args.offset ?? 0;
    const limit = args.limit ?? 200;
    const page = list.slice(offset, offset + limit);
    const active = activeTodos();
    return {
      items: page.map(toItem),
      total,
      counts: countsOf(todos),
      overdueCount: active.filter((t) => overdueMinutesOf(t, new Date()) !== undefined).length,
    };
  },

  todo_get: (args) => {
    refreshAll();
    return toDetail(findTodo(args.id));
  },

  todo_complete: (args) => {
    const t = findTodo(args.id);
    t.prevStatus = t.status;
    t.status = 'done';
    t.doneAt = nowIso();
    pushEvent(t, 'complete', { by: args.mode ?? 'user' });
    emitFor(t, 'complete');
    return toDetail(decorate(t, new Date()));
  },

  todo_undo: (args) => {
    const t = findTodo(args.id);
    if (t.status !== 'done' && t.status !== 'closed') {
      throw makeAppError('INVALID_ARG', '当前状态不可撤销');
    }
    t.status = t.prevStatus ?? 'open';
    delete t.doneAt;
    pushEvent(t, 'undo');
    emitFor(t, 'undo');
    return toDetail(decorate(t, new Date()));
  },

  todo_reopen: (args) => {
    const t = findTodo(args.id);
    t.status = 'open';
    delete t.doneAt;
    pushEvent(t, 'reopen');
    emitFor(t, 'reopen');
    return toDetail(decorate(t, new Date()));
  },

  todo_close: (args) => {
    const t = findTodo(args.id);
    t.prevStatus = t.status;
    t.status = 'closed';
    t.closedReason = 'user';
    pushEvent(t, 'close');
    emitFor(t, 'close');
    return toDetail(decorate(t, new Date()));
  },

  todo_postpone: (args) => {
    const t = findTodo(args.id);
    if (!args.preset && !args.until) {
      throw makeAppError('INVALID_ARG', 'preset 与 until 至少给一个');
    }
    const now = new Date();
    let until: Date;
    if (args.until) {
      const d = parseLocal(args.until);
      if (!d) throw makeAppError('INVALID_ARG', 'until 格式不对');
      until = d;
    } else if (args.preset === '1h') {
      until = oneHourLater(now);
    } else if (args.preset === 'offWork') {
      until = offWorkDate(cfg.reminders.offWork, now);
    } else {
      until = tomorrowMorning(now);
    }
    t.postponeUntil = utcIso(until);
    t.remindAt = utcIso(until);
    pushEvent(t, 'postpone', { until: localIso(until), preset: args.preset ?? 'custom' });
    emitFor(t, 'postpone');
    return toDetail(decorate(t, new Date()));
  },

  todo_set_not_mine: (args) => {
    const t = findTodo(args.id);
    const rule: MockRule = {
      id: nextId('rule'),
      kind: 'not_mine_msg',
      groupId: t.groupId,
      scope: 'single',
      createdAt: nowIso(),
    };
    rules.push(rule);
    t.status = 'rejected';
    pushEvent(t, 'notMine', { ruleId: rule.id });
    emitFor(t, 'notMine');
    return { ruleId: rule.id };
  },

  todo_ignore_kind: (args) => {
    const t = findTodo(args.id);
    const scope = args.scope;
    const affected = todos.filter(
      (x) => isActive(x) && (scope === 'account' || x.groupId === t.groupId),
    );
    const rule: MockRule = {
      id: nextId('rule'),
      kind: 'ignore_kind',
      groupId: scope === 'group' ? t.groupId : undefined,
      pattern: titleNormalized(t.title).slice(0, 6),
      scope,
      createdAt: nowIso(),
    };
    rules.push(rule);
    affected.forEach((x) => {
      x.status = 'rejected';
      pushEvent(x, 'ignoreKind', { ruleId: rule.id });
    });
    emitTodosChanged('ignoreKind', affected.map((x) => x.id));
    return { ruleId: rule.id, scope, affectedCount: affected.length };
  },

  todo_revoke_rule: (args) => {
    const rule = rules.find((r) => r.id === args.ruleId);
    if (!rule) throw makeAppError('NOT_FOUND', args.ruleId);
    rule.revokedAt = nowIso();
    // 恢复被该规则移出的待办
    const restored: string[] = [];
    todos.forEach((t) => {
      if (t.status === 'rejected' && t.events.some((e) => e.payload && typeof e.payload === 'object' && (e.payload as { ruleId?: string }).ruleId === rule.id)) {
        t.status = 'open';
        pushEvent(t, 'revokeRule', { ruleId: rule.id });
        restored.push(t.id);
      }
    });
    emitTodosChanged('revokeRule', restored);
    return undefined;
  },

  rules_list: () => ({
    items: rules
      .filter((r) => r.revokedAt === undefined)
      .map((r) => {
        const group = groups.find((g) => g.id === r.groupId);
        const view: RejectRuleView = {
          id: r.id,
          kind: r.kind,
          scope: r.scope,
          createdAt: r.createdAt,
        };
        if (r.groupId !== undefined) view.groupId = r.groupId;
        if (group?.name !== undefined) view.groupName = group.name;
        if (r.pattern !== undefined) view.pattern = r.pattern;
        return view;
      }),
  }),

  todo_accept_transfer: (args) => {
    const t = findTodo(args.id);
    const detectedTo =
      (t.events.find((e) => e.kind === 'suspectTransferred')?.payload as { to?: string } | undefined)?.to ||
      getTodoMeta(t.id).handoff?.assignee ||
      getTodoMeta(t.id).suggestedAssignee;
    t.prevStatus = 'suspectTransferred';
    t.status = 'closed';
    t.closedReason = 'transferred';
    if (detectedTo) t.ownerName = detectedTo;
    pushEvent(t, 'acceptTransfer', detectedTo ? { to: detectedTo } : undefined);
    emitFor(t, 'acceptTransfer');
    return toDetail(decorate(t, new Date()));
  },

  todo_reject_transfer: (args) => {
    const t = findTodo(args.id);
    t.status = 'open';
    pushEvent(t, 'rejectTransfer');
    emitFor(t, 'rejectTransfer');
    return toDetail(decorate(t, new Date()));
  },

  todo_create_manual: (args) => {
    const title = (args.title ?? '').trim();
    if (title.length === 0) {
      throw makeAppError('INVALID_ARG', '标题不能为空');
    }
    if (title.length > 120) {
      throw makeAppError('INVALID_ARG', '标题超过 120 字');
    }
    const now = new Date();
    const t = makeTodo({
      id: nextId('t'),
      title,
      origin: 'manual',
      ownerKind: 'me',
      ownerName: cfg.identity.myAliases[0] ?? '我',
      dueAtLocal: args.dueAtLocal,
      dueHasClock: args.dueHasClock ?? false,
      createdAt: utcIso(now),
      lastActionAt: utcIso(now),
      events: [{ kind: 'created', at: utcIso(now), payload: { from: 'manual' } }],
    });
    todos.unshift(t);
    emitFor(t, 'manual');
    return toDetail(decorate(t, now));
  },

  todo_update: (args) => {
    const t = findTodo(args.id);
    const patch = args.patch;
    if (patch.title !== undefined) {
      const title = patch.title.trim();
      if (title.length === 0) throw makeAppError('INVALID_ARG', '标题不能为空');
      if (title.length > 120) throw makeAppError('INVALID_ARG', '标题超过 120 字');
      t.title = title;
    }
    if (patch.dueAtLocal !== undefined) t.dueAtLocal = patch.dueAtLocal;
    if (patch.dueHasClock !== undefined) t.dueHasClock = patch.dueHasClock;
    if (patch.note !== undefined) t.actionText = patch.note;
    if (patch.ownerKind !== undefined) {
      const prevStatus = t.status;
      t.ownerKind = patch.ownerKind;
      if (patch.ownerKind === 'other') {
        t.origin = 'followUp';
        if (prevStatus === 'suspectTransferred') {
          const handoffName =
            getTodoMeta(t.id).handoff?.assignee ||
            (t.events.find((e) => e.kind === 'suspectTransferred')?.payload as { to?: string } | undefined)?.to ||
            getTodoMeta(t.id).suggestedAssignee;
          if (handoffName) t.ownerName = handoffName;
          t.status = 'open';
        }
      } else if (patch.ownerKind === 'me') {
        if (prevStatus === 'confirmPending') t.status = 'open';
        if (t.origin === 'followUp') t.origin = 'assigned';
        t.ownerName = cfg.identity.myAliases[0] ?? '阿远';
      }
    }
    if (patch.pinToTop) {
      t.pinnedTop = true;
      t.lastActionAt = nowIso();
      if (t.bucket === 'earlier') {
        t.bucket = 'mine';
      }
    }
    pushEvent(t, 'update', patch as unknown);
    emitFor(t, 'update');
    return toDetail(decorate(t, new Date()));
  },

  todo_set_pinned_note: (args) => {
    const t = findTodo(args.id);
    t.pinnedNote = args.pinned;
    pushEvent(t, args.pinned ? 'pinNote' : 'unpinNote');
    emitFor(t, 'pinNote');
    return toDetail(decorate(t, new Date()));
  },

  todo_reorder: (args) => {
    const order = args.ids;
    const index = new Map<string, number>();
    order.forEach((id, i) => index.set(id, i));
    todos.sort((a, b) => {
      const ia = index.get(a.id);
      const ib = index.get(b.id);
      if (ia === undefined && ib === undefined) return 0;
      if (ia === undefined) return 1;
      if (ib === undefined) return -1;
      return ia - ib;
    });
    emitTodosChanged('reorder', order);
    return undefined;
  },

  todo_rebuild_from_message: (args) => {
    const msg = messages.find((m) => m.id === args.messageId);
    if (!msg || msg.withdrawn || msg.isSystem || !msg.textDecoded) throw makeAppError('NOT_FOUND');
    const follow = args.replyDirection === 'followUp';
    const linked = msg.todos[0];
    if (args.replyDirection && linked) return toDetail(findTodo(linked.id));
    const title = (args.title ?? '').trim();
    if (title.length === 0) throw makeAppError('INVALID_ARG', '标题不能为空');
    if (title.length > 120) throw makeAppError('INVALID_ARG', '标题超过 120 字');

    // 参与合并去重：同群 + 同归属 + 归一标题相同 → 合并到已有待办
    const hash = dedupeHashOf(msg.groupId, follow ? 'other' : 'me', title);
    const existing = todos.find(
      (t) => isActive(t) && dedupeHashOf(t.groupId, t.ownerKind, t.title) === hash,
    );
    if (existing) {
      const src: TodoSource = {
        msgDedupeKey: msg.dedupeKey,
        role: 'rebuilt',
        quoteText: msg.text,
        sentAtUtc: msg.sentAtUtc,
      };
      if (!existing.sources.some((s) => s.msgDedupeKey === src.msgDedupeKey && s.role === 'rebuilt')) {
        existing.sources = [...existing.sources, src];
      }
      pushEvent(existing, 'rebuiltMerge', { messageId: msg.id });
      emitFor(existing, 'rebuiltMerge');
      return toDetail(decorate(existing, new Date()));
    }

    const now = new Date();
    const group = groups.find((g) => g.id === msg.groupId);
    const t = makeTodo({
      id: 'review-' + crypto.randomUUID(),
      title,
      groupId: msg.groupId,
      groupName: group?.name,
      origin: follow ? 'followUp' : 'rebuilt',
      ownerKind: follow ? 'other' : 'me',
      ownerName: follow ? '小林' : cfg.identity.myAliases[0] ?? '我',
      dueAtLocal: args.dueAtLocal,
      dueHasClock: args.dueHasClock ?? false,
      createdAt: utcIso(now),
      lastActionAt: utcIso(now),
      sources: [
        { msgDedupeKey: msg.dedupeKey, role: 'rebuilt', quoteText: msg.text, sentAtUtc: msg.sentAtUtc },
      ],
      events: [{ kind: 'created', at: utcIso(now), payload: { from: 'rebuilt', messageId: msg.id } }],
    });
    todos.unshift(t);
    emitFor(t, 'rebuilt');
    return toDetail(decorate(t, now));
  },

  initial_review: () => [],

  todo_canned_text: (args) => {
    const t = findTodo(args.id);
    if (args.kind === 'group') {
      return { text: t.groupName ?? '（未记录群名）' };
    }
    const who = t.ownerName ?? '你';
    const text = `「${t.title}」这件事想问一下进展，方便的话给个时间点～（${who}）`;
    return { text };
  },

  analytics_report: async ({query}) => (await import('../library/analyticsDemo')).analyticsDemo(query),
  analytics_save: async ({file}) => (await import('../library/analyticsDemo')).saveDemo(file),
  library_avatars: ({request})=>request.action==='check'
    ?{missing:3,count:2,host:'wx.qlogo.cn',ticket:'demo-avatars'}
    :request.action==='download'?{saved:true}:null,
  library_directory: ({action})=>{
    hasDirectory=action==='refresh';
    if(!hasDirectory)demoAlerts={...demoAlerts,mute:{groupValue:null,notifyMuted:false,pushMuted:false,notifyExceptions:[],pushExceptions:[]}};
    const available=groups.filter(g=>g.selected&&!g.paused&&!['paused','intelOnly'].includes(g.policy));
    const rooms=available.filter(g=>g.kind==='group').length;
    return hasDirectory?{contacts:available.length+1,groups:rooms,members:rooms*3}:{contacts:0,groups:0,members:0};
  },
  library_search_history:({request:r})=>{
    if(r.action==='save'){
      const group=r.groupId||'',word=r.keyword.trim();
      recentSearches=recentSearches.filter(s=>s.word!==word||s.group!==group);
      recentSearches.unshift({id:++searchSerial,word,group,at:new Date().toISOString()});
      recentSearches=recentSearches.slice(0,200);return 1;
    }
    const count=recentSearches.length;
    recentSearches=r.action==='clear'?[]:recentSearches.filter(s=>s.id!==r.id);
    return count-recentSearches.length;
  },
  library_table: async ({request:q})=>{
    const names:Record<typeof q.dataset,string>={contacts:'通讯录',directory:'微信通讯录',roster:'群名单',members:'发言成员',calls:'通话记录',withdrawals:'撤回记录',payments:'转账与红包',verifications:'好友验证',interactions:'朋友圈互动',searches:'搜索记录'};
    const scope=groups.filter(g=>g.selected&&!g.paused&&!['paused','intelOnly'].includes(g.policy)&&(!q.groupId||g.id===q.groupId));
    const allowed=visibleMessages().filter(m=>(!q.from||Date.parse(m.sentAtLocal)>=Date.parse(q.from))&&(!q.to||Date.parse(m.sentAtLocal)<=Date.parse(q.to)));
    const rows:import('../library/Directory').TableData['rows']=[];
    const cols=q.dataset==='interactions'?['动态时间','发布者','类别','互动','动态正文']:q.dataset==='searches'?['时间','关键词','搜索范围']:q.dataset==='directory'?['名称','微信 ID','类别','昵称','备注','微信号','更新时间']:q.dataset==='roster'?['名称','成员 ID','群聊','身份','群昵称','昵称','备注','群 ID','更新时间']:q.dataset==='contacts'?['名称','会话 ID','类别','人数','最近消息']:q.dataset==='members'?['名称','成员 ID','会话','消息数','最近发言']:['时间','会话','内容'];
    const within=(t:number)=>(!q.from||t>=Date.parse(q.from))&&(!q.to||t<=Date.parse(q.to));
    if(q.dataset==='searches'){
      for(const s of recentSearches){
        const g=scope.find(g=>g.id===s.group);
        if((g||!s.group&&!q.groupId)&&within(Date.parse(s.at)))rows.push({group:s.group,message:s.id,values:[new Date(s.at).toLocaleString(),s.word,g?.name||'全部会话']});
      }
    }else if(q.dataset==='interactions'){
      const feed=(await import('../library/archiveMock')).archiveMock({action:'list',section:'moments'});
      if(feed&&'items' in feed)for(const post of feed.items){
        if(!within(post.timestamp*1000))continue;
        for(const [kind,items] of [['点赞',post.likes],['评论',post.comments]] as const){
          if(!q.kind||q.kind===kind)for(const item of items)rows.push({group:post.id,values:[post.day,post.author,kind,item,post.text]});
        }
      }
    }
    const stamp='2026-12-22 09:30:00';
    if(q.dataset==='directory'&&hasDirectory&&(!q.kind||q.kind==='公众号'))rows.push({group:'gh_sample',values:['读书简报','gh_sample','公众号','读书简报','','',stamp]});
    if(q.dataset!=='searches'&&q.dataset!=='interactions')for(const group of scope){
      const list=allowed.filter(m=>m.groupId===group.id);
      if(q.dataset==='directory'){
        const kind=group.kind==='private'?'好友':'群聊';
        if(hasDirectory&&(!q.kind||q.kind===kind))rows.push({group:group.id,values:[group.name,group.id,kind,group.name,'','',stamp]});
      }else if(q.dataset==='roster'){
        if(hasDirectory&&group.kind==='group'){
          rows.push({group:group.id,values:['小林','sample-lin',group.name,'群主','林同学','小林','',group.id,stamp]},
            {group:group.id,values:['小夏','sample-xia',group.name,'管理员','夏天','小夏','',group.id,stamp]},
            {group:group.id,values:['安然','sample-an',group.name,'成员','安然','平安','',group.id,stamp]});
        }
      }else if(q.dataset==='contacts'){
        const type=group.kind==='private'?'好友':'群聊';
        if(!q.kind||q.kind===type)rows.push({group:group.id,values:[group.name,group.id,type,String(group.memberCount||''),list[0]?.sentAtLocal.slice(0,10)||'']});
      }else if(q.dataset==='members'){
        if(group.kind!=='group')continue;
        const senders=new Set(list.filter(m=>!m.isSystem&&!m.withdrawn).map(m=>m.senderName||''));
        for(const name of senders){
          const items=list.filter(m=>m.senderName===name&&!m.isSystem&&!m.withdrawn);
          rows.push({group:group.id,values:[name,items[0]?.senderId||'—',group.name,String(items.length),items[0]?.sentAtLocal.slice(0,10)||'']});
        }
      }else for(const m of list){
        if(q.dataset==='withdrawals'?m.withdrawn:!m.withdrawn&&(q.dataset==='calls'?[50,53].includes(m.typeCode):q.dataset==='payments'?/^\[(转账|红包)\]/.test(m.text):m.typeCode===37)){
          rows.push({group:group.id,message:m.id,values:[m.sentAtLocal.slice(0,16),group.name,m.withdrawn?'已撤回':m.text]});
        }
      }
    }
    const out=rows.filter(r=>(q.dataset!=='roster'||!q.kind||r.values[3]===q.kind)&&(!q.memberId||r.values[1]===q.memberId)&&r.values.join(' ').toLowerCase().includes(q.keyword?.trim().toLowerCase()||''));
    const offset=q.offset||0;
    return q.format?{name:names[q.dataset],rows:out.length}:{name:names[q.dataset],columns:cols,rows:out.slice(offset,offset+80),more:out.length>offset+80};
  },
  library_export: async ({request}) => (await import('../library/exportApi')).exportMock(request),
  assistant_open: async args => (await import('../library/assistantMock')).mockAssistant('assistant_open',args,groups,messages),
  assistant_ask: async args => (await import('../library/assistantMock')).mockAssistant('assistant_ask',args,groups,messages),
  assistant_forget: async args => (await import('../library/assistantMock')).mockAssistant('assistant_forget',args,groups,messages),
  library_notice: ()=>null,
  library_preferences: ({alerts})=>{
    if(alerts)demoAlerts=alerts;
    return {accounts:[{key:'demo',label:'演示账号',lastAt:nowIso(),current:true}],alerts:demoAlerts,noticeFlags:hasDirectory?{'g-dev':false}:{} as Record<string,boolean>};
  },
  library_glass: ()=>false,
  library_archive: async args=>(await import('../library/archiveMock')).archiveMock(args),
  library_media: ()=>new ArrayBuffer(0),
  library_transcribe: ()=>{throw makeAppError('INVALID_ARG','离线听写需要 Windows 客户端');},
  library_voice_relay: ()=>{throw makeAppError('INVALID_ARG','中转转写需要 Windows 客户端');},
  library_integration: ({action,filter})=>({current:'demo',interfaces:action==='interfaces'?[{host:'192.168.30.8',prefix:24},{host:'10.0.0.8',prefix:24}]:undefined,filter:filter??{mode:'all'},mutedCount:Number(hasDirectory&&demoAlerts.mute.groupValue===false
    &&!demoAlerts.mute.pushMuted&&!demoAlerts.mute.pushExceptions.includes('g-dev')),running:false,port:5031,push:false,archives:false,directory:false,chatMedia:false,mediaHosts:[],connections:0}),
  app_lock: ({action,password,newPassword})=>{
    if(action==='set'||action==='disable'||action==='password'){
      if(demoPassword&&password!==demoPassword)throw makeAppError('INVALID_ARG','密码不正确');
      if(action==='set')demoPassword=newPassword||'';
      if(action==='disable')demoPassword='';
      if(action==='password')demoLocked=false;
    }else if(action==='lock')demoLocked=!!demoPassword;
    const status={locked:demoLocked,enabled:!!demoPassword,hello:false};
    if(action!=='status')emit('wp://lock-changed',status);
    return status;
  },
  library_open: () => {window.open('/?win=library&mock=panel', 'wepulse-library');},
  library_catalog: () => {
    const list=visibleMessages();
    return groups.filter(g=>g.selected&&!g.paused&&!['paused','intelOnly'].includes(g.policy)).map(g=>{
      const m=list.find(v=>v.groupId===g.id);
      return {id:g.id,name:g.name,memberCount:g.memberCount,preview:m?.withdrawn?'消息已撤回':m?.text??'',
        lastAt:m?.sentAtLocal,latestId:m?.id,mine:m?.senderName==='阿远'};
    }).sort((a,b)=>(b.lastAt??'').localeCompare(a.lastAt??''));
  },
  library_calendar: ({groupId,month}) => {
    const data:import('./contract').LibraryCalendar={days:{},earlier:null,later:null};
    const list=visibleMessages().filter(m=>m.groupId===groupId&&!m.withdrawn)
      .sort((a,b)=>a.sentAtUtc.localeCompare(b.sentAtUtc)||a.id-b.id);
    for(const m of list){
      const day=m.sentAtLocal.slice(0,10), key=day.slice(0,7);
      if(key<month)data.earlier=key;
      else if(key>month){data.later=key;break;}
      else (data.days[day]??={count:0,first:m.id}).count++;
    }
    return data;
  },
  library_star: ({id,enabled}) => {
    if(!visibleMessages().some(m=>m.id===id&&!m.withdrawn)) throw makeAppError('NOT_FOUND');
    if(enabled) savedLibraryMessages.add(id); else savedLibraryMessages.delete(id);
  },
  library_page: ({query:q,includePins}) => {
    const allowed=visibleMessages();
    const target=q.around??q.before??q.after;
    const anchor=allowed.find(m=>m.id===target);
    if(target!==undefined && !anchor) throw makeAppError('NOT_FOUND');
    const group=q.around ? anchor?.groupId : q.groupId;
    const types:Record<string,number[]>={photo:[3],video:[43,62],media:[3,43,62],voice:[34],emoji:[47],text:[1,49],place:[42,48],call:[50,53]};
    const list=allowed.filter(m=>(!group||m.groupId===group)
      &&(!q.senderId||q.senderId===(m.senderId||m.senderName))
      &&(!q.starred||(!m.withdrawn&&savedLibraryMessages.has(m.id)))
      &&(!q.from||Date.parse(m.sentAtLocal)>=Date.parse(q.from))
      &&(!q.to||Date.parse(m.sentAtLocal)<=Date.parse(q.to))
      &&(!q.keyword||(!m.withdrawn&&m.text.toLowerCase().includes(q.keyword.toLowerCase())))
      &&(!q.category||q.category==='all'||(q.category==='withdrawn'?m.withdrawn:
        !m.withdrawn&&(q.category==='link'?/https?:/.test(m.text):types[q.category]?.includes(m.typeCode)))));
    const pos=list.findIndex(m=>m.id===target);
    const n=q.limit??60;
    const start=q.around?Math.max(0,pos-Math.floor(n/2)):q.after?Math.max(0,pos-n):q.before?pos+1:0;
    const end=q.after?pos:start+n;
    const pins=hasDirectory&&includePins&&groups.some(g=>g.id===group&&g.kind==='group')
      ?allowed.filter(m=>m.groupId===group&&!m.withdrawn&&!m.isSystem&&m.textDecoded).slice(0,2)
        .map(m=>({id:m.id,groupId:m.groupId,sender:m.senderName,text:m.text.split('\n[引用]')[0]!.slice(0,120),updatedAt:'2026-12-22T09:30:00'}))
      :undefined;
    return {pins,older:end<list.length,newer:start>0,items:list.slice(start,end).map(m=>({
      ...m,text:m.withdrawn?'':m.text,mine:m.senderName==='阿远',senderId:m.senderId||m.senderName,
      quotedId:m.id===25&&!m.withdrawn&&allowed.some(x=>x.id===24&&!x.withdrawn)?24:undefined,
      starred:!m.withdrawn&&savedLibraryMessages.has(m.id),
    }))};
  },
  msg_search: (args) => {
    let list = messages.filter(m => groups.some(g => g.id === m.groupId && g.selected && !g.paused && !['paused','intelOnly'].includes(g.policy)));
    if (args.replyDirection) list = list.filter(m => m.replyDirection === args.replyDirection && !m.hasTodo && !ignoredReplies.has(m.id));
    if (args.groupId) list = list.filter((m) => m.groupId === args.groupId);
    if (args.from) {
      const from = parseLocal(args.from);
      if (from) list = list.filter((m) => (parseLocal(m.sentAtLocal)?.getTime() ?? 0) >= from.getTime());
    }
    if (args.to) {
      const to = parseLocal(args.to);
      if (to) list = list.filter((m) => (parseLocal(m.sentAtLocal)?.getTime() ?? 0) <= to.getTime());
    }
    if (args.keyword) {
      const kw = args.keyword.toLowerCase();
      list = list.filter((m) => !m.withdrawn && m.text.toLowerCase().includes(kw));
    }
    const sorted = [...list].sort((a, b) => b.sentAtUtc.localeCompare(a.sentAtUtc));
    const total = sorted.length;
    const offset = args.offset ?? 0;
    const limit = args.limit ?? 50;
    const items: MsgItem[] = sorted.slice(offset, offset + limit).map((m) => ({
      id: m.id,
      groupId: m.groupId,
      senderName: m.senderName,
      sentAtLocal: m.sentAtLocal,
      text: m.withdrawn ? '' : m.text,
      textDecoded: m.textDecoded,
      isSystem: m.isSystem,
      withdrawn: m.withdrawn,
      hasTodo: m.hasTodo,
    }));
    return { items, total };
  },

  msg_ignore_reply: ({ id }) => {
    ignoredReplies.add(id);
    saveReview();
    emitIslandView();
  },

  msg_get: (args) => {
    const m = messages.find((x) => x.id === args.id);
    if (!m) throw makeAppError('NOT_FOUND', String(args.id));
    const { dedupeKey: _d, sentAtUtc: _u, ...rest } = m;
    return rest;
  },

  articles_list: args => listArticles(articles, args),
  article_get: ({ url }) => findArticle(url),
  article_summarize: ({ url }) => {
    const article = findArticle(url);
    if (article.fetchStatus !== 'blocked') {
      article.summary ??= { oneLiner: article.digest || article.title, keyPoints: [article.title], actionItems: [], tags: [] };
      article.fetchStatus = 'summarized';
      article.summarizedAt = nowIso();
    }
    emit('wp://articles-changed', { reason: 'summarize', count: 1 });
    return { ...article };
  },
  article_add_todo: args => {
    const a = findArticle(args.url);
    const t = makeTodo({ id: nextId('t'), title: args.title, origin: 'manual', ownerKind: 'me',
      groupId: a.groupId ?? undefined, groupName: a.groupName ?? undefined,
      dueAtLocal: args.dueAtLocal, dueHasClock: args.dueHasClock ?? false,
      createdAt: nowIso(), lastActionAt: nowIso(),
      events: [{ kind: 'created', at: nowIso(), payload: { url: a.url } }] });
    todos.unshift(t);
    emitFor(t, 'article');
    return toDetail(decorate(t, new Date()));
  },
  open_external_url: ({ url }) => {
    if (!url.startsWith('https://mp.weixin.qq.com/')) throw makeAppError('INVALID_ARG');
    window.open(url, '_blank', 'noopener,noreferrer');
  },
  island_state: () => ({ ...islandViewOf(), detached, panelVisible }),

  island_layout: (args) => {
    if (args.state === 'panel') return;
    forcedIslandState = args.state;
    if (args.dock) detached = false;
    else if (args.detached != null) detached = args.detached;
    if (args.commit && args.dragX != null && args.dragY != null) {
      detached = outsideSnapZone([args.dragX, args.dragY, innerWidth - args.dragX, innerHeight - args.dragY]);
    }
    const nextAnchor = args.anchor ?? cfg.display.anchor;
    layoutLog.push({
      state: args.state,
      anchor: nextAnchor,
      width: args.width ?? 0,
      height: args.height ?? 0,
      at: nowIso(),
    });
    if (layoutLog.length > 200) layoutLog.shift();
    return undefined;
  },

  island_set_pinned: (args) => {
    cfg.display = { ...cfg.display, pinned: args.pinned };
    emitIslandView();
    return undefined;
  },

  island_set_mode: (args) => {
    cfg.display = { ...cfg.display, mode: args.mode };
    emitIslandView();
    return undefined;
  },

  island_show_panel: ({ bucket, view, todoId }) => {
    panelVisible = true;
    if (bucket) emit('wp://select-bucket', { bucket });
    // 模拟历史页会在当前标签跳转，其他标签有独立的数据集。
    if (!todoId) emit('wp://select-view', { view: view ?? 'todos' });
    emitIslandView();
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      const fromWin = url.searchParams.get('win');
      url.searchParams.set('win', 'panel');
      if (todoId) url.searchParams.set('todoId', todoId);
      else url.searchParams.delete('todoId');
      url.searchParams.delete('section');
      if (bucket) url.searchParams.set('bucket', bucket);
      else url.searchParams.delete('bucket');
      if (view === 'articles') url.searchParams.set('view', 'articles');
      else url.searchParams.delete('view');
      if (['articles'].includes(url.searchParams.get('mock') ?? '')) url.searchParams.set('mock', 'panel');

      if (fromWin === 'panel') {
        if (bucket || view) window.location.assign(url.toString());
        return;
      }
      if (fromWin === 'settings' || fromWin === 'history') {
        // 从设置页打开清单直接在当前视图呈现，内置浏览器即使拦截 window.open 也绝不会「点了没反应」
        window.location.assign(url.toString());
        return;
      }
      // 灵动岛点胶囊模拟桌面弹出独立小浮窗；若浏览器拦截弹窗则自动回退到当前标签打开
      const opened = window.open(url.toString(), 'wepulse-panel', 'width=380,height=540');
      if (!opened) window.location.assign(url.toString());
    }
  },

  island_hide: () => {
    panelVisible = false;
    emitIslandView();
    if (typeof window !== 'undefined') {
      window.close();
      // 非脚本弹出的标签页 window.close 会被浏览器忽略，此时收起清单回落到灵动岛视图完成闭环
      window.setTimeout(() => {
        const u = new URL(window.location.href);
        if (u.searchParams.get('win') === 'panel') {
          u.searchParams.set('win', 'island');
          u.searchParams.delete('section');
          u.searchParams.delete('bucket');
          u.searchParams.delete('view');
          window.location.assign(u.toString());
        }
      }, 80);
    }
  },

  note_open: (args) => {
    findTodo(args.todoId);
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(
        `${window.location.pathname}?win=note&todoId=${encodeURIComponent(args.todoId)}`,
        '_blank',
        'width=300,height=180',
      );
    }
    return undefined;
  },

  note_close: (args) => {
    const t = findTodo(args.todoId);
    t.pinnedNote = false;
    emitFor(t, 'noteClose');
    return undefined;
  },

  settings_open: (args) => {
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('win', 'settings');
      if (args.section) url.searchParams.set('section', args.section);
      else url.searchParams.delete('section');
      url.searchParams.delete('bucket');
      url.searchParams.delete('view');
      const opened = window.open(url.toString(), '_blank');
      if (!opened) window.location.assign(url.toString());
    }
    return undefined;
  },

  notify_pause: (args) => {
    const minutes = args.minutes ?? 60;
    notifyPaused = true;
    notifyUntil = utcIso(new Date(Date.now() + minutes * 60_000));
    emitIslandView();
    return { paused: true, until: notifyUntil };
  },

  notify_resume: () => {
    notifyPaused = false;
    notifyUntil = undefined;
    emitIslandView();
    return { paused: false };
  },

  notify_status: () => ({ paused: notifyPaused, until: notifyUntil, enabled: cfg.reminders.enabled }),

  diag_text: () => {
    const lines = [
      'WePulse 诊断信息',
      `版本：0.1.0-mock`,
      `系统：Windows 11 (mock)`,
      `微信版本：${cfg.account?.wxVersion ?? '未检测到'}`,
      `读取状态：${readState.running ? '正在读取' : '空闲'}`,
      `待分析：${readState.pendingAnalysis}`,
      `最近错误：${lastTestResult && !lastTestResult.ok ? lastTestResult.message : '无'}`,
      '各群覆盖：',
      ...groups.map((g, i) => {
        const cov = g.coverage;
        const from = cov?.coveredFrom ?? '—';
        const to = cov?.coveredTo ?? '—';
        const gaps = cov?.gaps.length ?? 0;
        return `  group#${i + 1}：${from} ~ ${to}，缺口 ${gaps} 段`;
      }),
      '（本诊断不含群名、聊天原文与密钥）',
    ];
    return { text: lines.join('\n') };
  },
};

/** mock 版命令入口（与真实 `invoke` 同签名） */
export async function mockInvoke<K extends CommandName>(
  cmd: K,
  args: CommandArgs<K>,
): Promise<CommandResult<K>> {
  const handler = handlers[cmd] as
    | ((a: CommandArgs<K>) => CommandResult<K> | Promise<CommandResult<K>>)
    | undefined;
  if (!handler) {
    throw makeAppError('UNKNOWN', `mock 未实现命令 ${String(cmd)}`);
  }
  // 模拟真实 IPC 的异步性
  await new Promise<void>((resolve) => setTimeout(resolve, 12));
  const result = await handler(args ?? ({} as CommandArgs<K>));
  return result;
}

// ---------------------------------------------------------------------------
// 初始化与调试入口
// ---------------------------------------------------------------------------

reset(false);

if (typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>)['__wepulseMock'] = {
    layoutLog,
    getScenario: () => scenario,
    setScenario: (next: string) => {
      scenario = next;
      reset(true);
    },
    /** 清空持久化并回到初始样例数据 */
    reset: () => reset(true),
    /** 直接调用一条命令（模拟托盘等宿主侧动作） */
    invoke: (cmd: string, args: unknown) =>
      mockInvoke(cmd as CommandName, (args ?? {}) as CommandArgs<CommandName>),
    /** 强制刷新派生状态（用于测试「过期」随时间变化） */
    refresh: () => emitTodosChanged('manualRefresh', []),
    overdueTextOf: (id: string) => {
      const t = todos.find((x) => x.id === id);
      return t ? formatOverdue(t.overdueMinutes) : '';
    },
    daysAgo,
  };
}
