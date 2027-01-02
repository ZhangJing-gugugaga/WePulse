/**
 * WePulse 前后端 IPC 契约（TS 侧唯一事实源）
 *
 * 与 `docs/IMPLEMENTATION-DESIGN.md` 第 4.3 / 5.1 / 5.2 / 5.3 节一一对应，
 * 字段名与 Rust `src-tauri/src/ipc/dto.rs` 的 camelCase 序列化结果逐字段同名同义。
 *
 * 纪律：
 * 1. 组件层只允许通过 `src/ipc/client.ts` 调用命令，不允许直接 `invoke`。
 * 2. 命令名一律 `snake_case`，事件名一律 `wp://kebab-case`。
 * 3. 可选字段一律用 `?`，前端不得假设字段必然存在。
 */

/** 本地 ISO 时间，形如 `2026-12-12T10:00:00+08:00`（仅用于显示） */
export type IsoLocal = string;
/** UTC ISO 时间，形如 `2026-12-12T02:00:00Z`（仅用于比较） */
export type IsoUtc = string;
/** 待办稳定身份 */
export type Uuid = string;

// ---------------------------------------------------------------------------
// 错误
// ---------------------------------------------------------------------------

export type ErrCode =
  | 'WX_NOT_LOGGED_IN'
  | 'WX_VERSION_UNSUPPORTED'
  | 'WX_KEY_UNAVAILABLE'
  | 'WX_DB_LOCKED'
  | 'WX_SNAPSHOT_FAILED'
  | 'WX_SCHEMA_UNSUPPORTED'
  | 'WX_BLOCKED_BY_SECURITY'
  | 'WX_NO_LOCAL_RECORD'
  | 'MODEL_NO_KEY'
  | 'MODEL_AUTH'
  | 'MODEL_BALANCE'
  | 'MODEL_RATE_LIMIT'
  | 'MODEL_TIMEOUT'
  | 'MODEL_BAD_OUTPUT'
  | 'QUOTA_LOCAL_CAP'
  | 'DB_ERROR'
  | 'NOT_FOUND'
  | 'INVALID_ARG'
  | 'CANCELLED'
  | 'UNKNOWN';

/** 统一错误对象：`invoke` reject 时抛出，界面只用 userMessage + nextAction */
export interface AppError {
  code: ErrCode;
  /** 日常用语原因 */
  userMessage: string;
  /** 唯一下一步 */
  nextAction: string;
  /** 仅供诊断，不直接展示给成员 */
  detail?: string;
  retryable: boolean;
}

// ---------------------------------------------------------------------------
// 待办领域
// ---------------------------------------------------------------------------

export type Bucket = 'mine' | 'followUp' | 'confirm' | 'earlier' | 'archived';
export type TodoStatus =
  | 'open'
  | 'confirmPending'
  | 'suspectDone'
  | 'suspectTransferred'
  | 'done'
  | 'closed'
  | 'rejected'
  | 'archived';
export type Origin = 'assigned' | 'myPromise' | 'followUp' | 'manual' | 'rebuilt';
export type OwnerKind = 'me' | 'other' | 'unknown';
export type Urgency = 'normal' | 'high';
export type SourceRole =
  | 'primary'
  | 'reschedule'
  | 'completion'
  | 'transfer'
  | 'withdraw'
  | 'rebuilt';

export interface TodoSource {
  msgDedupeKey: string;
  role: SourceRole;
  quoteText?: string;
  sentAtUtc?: IsoUtc;
}


export type ArticleFetchStatus =
  | 'pending'
  | 'fetched'
  | 'summarized'
  | 'blocked'
  | 'deleted'
  | 'failed';

export interface ArticleSummaryContent {
  oneLiner: string;
  keyPoints: string[];
  actionItems: string[];
  tags: string[];
}

export interface ArticleView {
  url: string;
  groupId: string | null;
  groupName: string | null;
  msgId: number | null;
  title: string;
  officialName: string | null;
  author: string | null;
  publishedAt: string | null;
  digest: string | null;
  summary: ArticleSummaryContent | null;
  fetchStatus: ArticleFetchStatus;
  errorNote: string | null;
  fetchedAt: string | null;
  summarizedAt: string | null;
  createdAt: string;
}

export interface ArticleListResult {
  items: ArticleView[];
  total: number;
}

export type ConversationType = 'group' | 'private';
export type PanelView = 'todos' | 'articles';

export interface TodoItem {
  conversationType?: ConversationType;
  id: Uuid;
  groupId?: string;
  groupName?: string;
  title: string;
  actionText?: string;
  origin: Origin;
  ownerKind: OwnerKind;
  ownerName?: string;
  status: TodoStatus;
  bucket: Bucket;
  dueAtLocal?: IsoLocal;
  dueHasClock: boolean;
  dueRaw?: string;
  remindAt?: IsoUtc;
  postponeUntil?: IsoUtc;
  urgency: Urgency;
  mustRead: boolean;
  modelConfirmed: boolean;
  confidence?: number;
  pinnedNote: boolean;
  pinnedTop?: boolean;
  createdAt: IsoUtc;
  updatedAt: IsoUtc;
  doneAt?: IsoUtc;
  /** 过期分钟数；未过期或无截止时间时缺省 */
  overdueMinutes?: number;
  sources: TodoSource[];
}

export interface TodoEvent {
  kind: string;
  at: IsoUtc;
  payload: unknown;
}

export interface MessageChainItem {
  id: number;
  senderName?: string;
  sentAtLocal: IsoLocal;
  text: string;
  textDecoded: boolean;
  isSystem: boolean;
  withdrawn: boolean;
}

export interface TodoDetail extends TodoItem {
  events: TodoEvent[];
  messageChain: MessageChainItem[];
  canUndo: boolean;
  canReopen: boolean;
}

export interface TodoListResult {
  items: TodoItem[];
  total: number;
  counts: Record<Bucket, number>;
  overdueCount: number;
}

// ---------------------------------------------------------------------------
// 配置
// ---------------------------------------------------------------------------

export type ReadMode = 'manual' | 'scheduled';
export type DisplayMode = 'island' | 'trayOnly';
export type Anchor = 'top' | 'left' | 'right' | 'bottom';
export type GroupPolicy = 'all' | 'taskOnly' | 'intelOnly' | 'paused';
export type ConnState = 'ok' | 'disconnected' | 'unsupported' | 'noKey' | 'balance';

export interface AccountView {
  maskedId: string;
  wxVersion?: string;
  lastOkReadAt?: IsoUtc;
}

export interface CoverageGap {
  from: IsoLocal;
  to: IsoLocal;
  reason: string;
}

export interface CoverageView {
  conversationType?: ConversationType;
  groupId: string;
  groupName: string;
  source: 'builtin' | 'import' | 'playback';
  coveredFrom?: IsoLocal;
  coveredTo?: IsoLocal;
  lastOkAt?: IsoUtc;
  lastError?: AppError;
  gaps: CoverageGap[];
}

export interface GroupView {
  kind?: ConversationType;
  id: string;
  name: string;
  memberCount?: number;
  selected: boolean;
  paused: boolean;
  policy: GroupPolicy;
  myAliases: string[];
  coverage?: CoverageView;
}

export interface GroupSelection {
  groupId: string;
  selected?: boolean;
  paused?: boolean;
  policy?: GroupPolicy;
  myAliases?: string[];
}

export interface ReadSettings {
  mode: ReadMode;
  intervalMinutes: number;
  firstDays: number;
}

export interface IdentitySettings {
  myAliases: string[];
}

export interface ReminderSettings {
  enabled: boolean;
  leadMinutes: number;
  highUrgencyCard: boolean;
  dndFrom?: string;
  dndTo?: string;
  workStart: string;
  offWork: string;
}

export interface DisplaySettings {
  protect?: boolean;
  mode: DisplayMode;
  pinned: boolean;
  reduceMotion: boolean;
  anchor: Anchor;
  offset: number;
}

export interface PrivacySettings {
  modelNoticeAccepted: boolean;
  wxRiskAccepted: boolean;
}

export interface UsageSettings {
  todayCalls: number;
  monthCalls: number;
  todayEstMicro: number;
  monthEstMicro: number;
  capDailyCalls?: number;
  capMonthlyCalls?: number;
}

/**
 * 密钥来源（只报告来源，**不携带密钥任何字符**）。
 * - `env`：开发环境注入的密钥，成员无需粘贴；
 * - `dpapi`：成员在向导里粘贴并保存的密钥；
 * - `none`：当前没有密钥。
 */
export type KeySource = 'env' | 'dpapi' | 'none';
export type ModelProtocol = 'chat' | 'responses' | 'anthropic' | 'gemini';

export interface AdvancedSettings {
  protocol?: ModelProtocol;
  model: string;
  baseUrl: string;
  /** 密钥来源；后端未提供时按「未填写」处理 */
  keySource?: KeySource;
  /** 当前生效的在线更新地址（支持逗号或换行填多个备用地址） */
  updateUrl?: string;
  /** 编译期预置的默认更新地址 */
  defaultUpdateUrl?: string;
  /** 用户点击「忽略此版本」记住的版本号 */
  updateIgnoredVersion?: string;
}

export interface ConfigView {
  /** 0..5，0 表示还没开始；已完成则为 5 */
  onboardStep: number;
  onboardDone: boolean;
  localList?: boolean;
  account?: AccountView;
  groups: GroupView[];
  read: ReadSettings;
  identity: IdentitySettings;
  reminders: ReminderSettings;
  display: DisplaySettings;
  privacy: PrivacySettings;
  usage: UsageSettings;
  advanced: AdvancedSettings;
}

export interface ConfigPatch {
  onboardStep?: number;
  onboardDone?: boolean;
  localList?: boolean;
  read?: Partial<ReadSettings>;
  identity?: Partial<IdentitySettings>;
  reminders?: Partial<ReminderSettings>;
  display?: Partial<DisplaySettings>;
  privacy?: Partial<PrivacySettings>;
  /** 只允许改服务地址、更新地址与默认设置；`keySource` 由后端报告，前端不可写 */
  advanced?: Partial<Pick<AdvancedSettings, 'protocol' | 'model' | 'baseUrl' | 'updateUrl' | 'updateIgnoredVersion'>>;
  /** 用量上限可调（真实余额以服务商返回为准，这里只是本机估算上限） */
  usage?: Partial<Pick<UsageSettings, 'capDailyCalls' | 'capMonthlyCalls'>>;
}

export interface AppInfo {
  version: string;
  wxVersion?: string;
  winVersion: string;
  mode: DisplayMode;
  firstRun: boolean;
}

export interface UpdateCheckView {
  currentVersion: string;
  available: boolean;
  version?: string;
  date?: string;
  body?: string;
  ignored: boolean;
  endpoint: string;
}

export interface UpdateProgressPayload {
  phase: 'downloading' | 'installing';
  downloaded: number;
  total?: number;
}

// ---------------------------------------------------------------------------
// 微信连接与密钥
// ---------------------------------------------------------------------------

export interface WxDetect {
  available: boolean;
  /** 本机安装和运行证据。进程检测失败时省略 clientRunning。 */
  installed?: boolean;
  clientRunning?: boolean;
  /** 当前存储位置的候选账号目录数。只有受支持来源能确认正在登录的账号。 */
  accountCount?: number;
  accountVerified?: boolean;
  wxVersion?: string;
  accountMasked?: string;
  storageRoot?: string;
  hasLocalRecord: boolean;
  lastOkReadAt?: IsoUtc;
  reason?: AppError;
  /**
   * 找不到聊天记录存放位置（完全找不到数据根，或压根没装微信）时为 `true`。
   *
   * 语义（与后端对齐）：
   * - `true`：展示「告诉我们聊天记录放在哪」的路径配置指引页；
   * - 已找到目录仍需依据候选数量、当前账号和读取授权解释阻塞。
   * - `false` 且 `available=true`：正常。
   *
   * 前端不得把所有 `available=false` 一律渲染成「连接失败」。
   */
  needPathSetup: boolean;
  /** 日常用语的补充说明与唯一下一步（后端已含「设置→账号与存储→存储位置」路径提示） */
  hint?: string;
}

export type TestKind = 'ok' | 'auth' | 'balance' | 'network' | 'badModel' | 'unknown';

export interface TestResult {
  ok: boolean;
  kind: TestKind;
  message: string;
  nextAction: string;
  latencyMs?: number;
  model?: string;
}

export interface KeyStatus {
  present: boolean;
  lastResult?: TestResult;
}

// ---------------------------------------------------------------------------
// 读取与覆盖
// ---------------------------------------------------------------------------

export type ReadTrigger = 'manual' | 'scheduled' | 'boot' | 'backfill' | 'initial';
export type GroupPhase =
  | 'queued'
  | 'snapshot'
  | 'decrypt'
  | 'extract'
  | 'persist'
  | 'analyze'
  | 'done'
  | 'failed';

export interface GroupProgress {
  analyzedMessages?: number;
  totalMessages?: number;
  currentBatch?: number;
  totalBatches?: number;
  articlesFound?: number;
  conversationType?: ConversationType;
  groupId: string;
  groupName: string;
  phase: GroupPhase;
  readTo?: IsoLocal;
  inserted: number;
  skipped: number;
  error?: AppError;
}

export interface ReadStateView {
  running: boolean;
  runId?: string;
  trigger?: string;
  startedAt?: IsoUtc;
  totalGroups: number;
  doneGroups: number;
  perGroup: GroupProgress[];
  pendingAnalysis: number;
}

export interface ReadFinishedPayload {
  error?: AppError;
  runId: string;
  ok: boolean;
  gaps: number;
  inserted: number;
}

export interface ReadProgressPayload {
  analyzedMessages?: number;
  totalMessages?: number;
  currentBatch?: number;
  totalBatches?: number;
  articlesFound?: number;
  conversationType?: ConversationType;
  runId: string;
  perGroup: GroupProgress[];
  doneGroups: number;
  totalGroups: number;
}

// ---------------------------------------------------------------------------
// 消息（首轮最小）
// ---------------------------------------------------------------------------

export type ReplyDirection = 'mine' | 'followUp';

export interface MsgItem {
  conversationType?: ConversationType;
  id: number;
  groupId: string;
  senderName?: string;
  sentAtLocal: IsoLocal;
  text: string;
  textDecoded: boolean;
  isSystem: boolean;
  withdrawn: boolean;
  hasTodo: boolean;
}

export interface MsgDetail extends MsgItem {
  senderId?: string;
  typeCode: number;
  quote?: { senderName?: string; text: string };
  todos: { id: string; title: string }[];
}

export type PushFilter={mode:'all'}|{mode:'only'|'except';groups:string[]};
export type MuteSettings={
  groupValue:boolean|null;
  notifyMuted:boolean;
  pushMuted:boolean;
  notifyExceptions:string[];
  pushExceptions:string[];
};
export type MessageAlerts={enabled:boolean;only:boolean;groups:string[];mute:MuteSettings};
export type ProfileState={accounts:{key:string;label:string;lastAt?:string;current:boolean}[];alerts:MessageAlerts;noticeFlags:Record<string,boolean>};
export type HelloStatus='available'|'setup'|'policy'|'absent'|'busy'|'unknown';
export type LockState={initializing?:boolean;locked:boolean;enabled:boolean;hello:boolean;helloStatus?:HelloStatus};
export type LockRequest={action:'status'|'helloStatus'|'set'|'setHello'|'disable'|'lock'|'password'|'hello';password?:string;newPassword?:string;hello?:boolean};

export interface LibraryMessage extends MsgItem {
  avatar?: string;
  card?: {kind:'file'|'link'|'applet'|'history';title:string;url?:string;bytes?:number;lines?:string[]};
  attachment?: {entryId:string;files:import('../library/archiveModel').ArchiveMedia[]};
  senderId?: string | null;
  mine: boolean;
  typeCode: number;
  subtype?: number | null;
  quotedId?: number | null;
  quote?: MsgDetail['quote'];
  starred: boolean;
}

export interface LibraryQuery {
  groupId?: string;
  senderId?: string;
  before?: number;
  after?: number;
  around?: number;
  category?: string;
  keyword?: string;
  limit?: number;
  from?: string;
  to?: string;
  starred?: boolean;
}
export interface LibraryCalendar {
  earlier: string | null;
  later: string | null;
  days: Record<string, {count: number; first: number}>;
}

export interface LibraryConversation {
  avatar?: string;
  id: string;
  name: string;
  memberCount?: number | null;
  lastAt?: string | null;
  preview: string;
  latestId?: number | null;
  mine: boolean;
}
export type AvatarPlan = {missing:number;count:number;host:string;ticket?:string};
export interface RoomPin {
  id: number;
  groupId: string;
  sender?: string | null;
  text: string;
  updatedAt: string;
}
export interface LibraryPage {
  items: LibraryMessage[];
  pins?: RoomPin[];
  older: boolean;
  newer: boolean;
}

export interface MsgSearchResult {
  items: MsgItem[];
  total: number;
}

// ---------------------------------------------------------------------------
// 灵动岛
// ---------------------------------------------------------------------------

export type IslandState = 'strip' | 'capsule' | 'panel' | 'toast';
export type TopPriorityKind = 'error' | 'overdue' | 'reading' | 'todo' | 'paused' | 'empty';
export type Tone = 'neutral' | 'warn' | 'danger';

export interface TopPriority {
  kind: TopPriorityKind;
  text: string;
  tone: Tone;
}

export interface IslandView {
  detached?: boolean;
  panelVisible?: boolean;
  state: IslandState;
  anchor: Anchor;
  pendingCount: number;
  mineCount: number;
  followUpCount: number;
  confirmCount: number;
  overdueCount: number;
  reading: boolean;
  paused: boolean;
  modelPending: number;
  conn: ConnState;
  topPriority: TopPriority;
}

/**
 * `island_layout` 入参。
 *
 * 贴边锚点与偏移的**权威判定在后端**（最近边 + 48 DIP 吸附区 + 平滑移动）。
 * 前端拖动时只上报指针在岛窗口内的坐标，不自己算 anchor / offset，
 * 也不要用 `cfg_patch` 回写 `display.anchor/offset`（会用窗口相对坐标覆盖后端的权威值）。
 */
export interface IslandLayoutArgs {
  detached?: boolean;
  dock?: boolean;
  /** 缩放时距被拖边的横纵间隙由 dragX / dragY 传入。 */
  resizeEdge?: 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';
  /** Windows 减少动画优先于应用动画设置。 */
  motionOff?: boolean;
  state: IslandState;
  anchor?: Anchor;
  width?: number;
  height?: number;
  offset?: number;
  /** 指针在岛窗口内的 CSS 坐标（`pointermove` 的 `clientX`），拖动时上报 */
  dragX?: number;
  /** 指针在岛窗口内的 CSS 坐标（`pointermove` 的 `clientY`），拖动时上报 */
  dragY?: number;
  /** 一次拖动结束时传 `true`，后端把权威锚点 / 偏移落库 */
  commit?: boolean;
}

// ---------------------------------------------------------------------------
// 提醒与诊断
// ---------------------------------------------------------------------------

export interface NotifyStatus {
  systemAllowed?: boolean | null;
  lastFailure?: IsoUtc | null;
  paused: boolean;
  until?: IsoUtc;
  enabled: boolean;
}

// ---------------------------------------------------------------------------
// 移除群（S16）
// ---------------------------------------------------------------------------

export type PurgeMode = 'none' | 'derived' | 'all';

export interface PurgePreview {
  todos: number;
  messages: number;
  gaps: number;
  runs: number;
}

export interface PurgeResult {
  removed: true;
  purged: { todos: number; messages: number };
}

// ---------------------------------------------------------------------------
// 规则（RejectRule 视图）
// ---------------------------------------------------------------------------

export type RejectRuleKind = 'not_mine_msg' | 'not_mine_pattern' | 'ignore_kind' | 'transfer_out';

export interface RejectRuleView {
  id: string;
  kind: RejectRuleKind;
  groupId?: string;
  groupName?: string;
  pattern?: string;
  scope: 'single' | 'group' | 'account';
  createdAt: IsoUtc;
  revokedAt?: IsoUtc;
}

// ---------------------------------------------------------------------------
// 事件载荷
// ---------------------------------------------------------------------------

export interface TodosChangedPayload {
  reason: string;
  changedIds: string[];
  counts: Record<Bucket, number>;
}

export interface CoverageChangedPayload {
  groups: string[];
}

export interface ToastPayload {
  todoId: string;
  groupId?: string;
  title: string;
  dueText?: string;
  urgency: Urgency;
}

export interface UsageChangedPayload {
  todayCalls: number;
  monthCalls: number;
  pendingAnalysis: number;
}

export interface ConnChangedPayload {
  conn: ConnState;
  reason?: AppError;
}

export interface OnboardStepPayload {
  step: number;
}

/**
 * 事件名 → 载荷类型
 *
 * 待办通知复用 select-view。新消息通知仅提示主窗口领取一次定位编号。
 */
export interface EventMap {
  'wp://message-notice': null;
  'wp://select-view': { view: PanelView; todoId?: string | null };
  'wp://articles-changed': { reason: string; count?: number };
  'wp://account-changed': null;
  'wp://lock-changed': LockState;
  'wp://todos-changed': TodosChangedPayload;
  'wp://island-view': IslandView;
  'wp://read-progress': ReadProgressPayload;
  'wp://read-finished': ReadFinishedPayload;
  'wp://coverage-changed': CoverageChangedPayload;
  'wp://toast': ToastPayload;
  'wp://usage-changed': UsageChangedPayload;
  'wp://conn-changed': ConnChangedPayload;
  'wp://settings-opened': null;
  'wp://settings-changed': null;
  'wp://tray-open-todos': object;
  'wp://select-bucket': { bucket: Bucket };
  'wp://onboard-step': OnboardStepPayload;
  'wp://update-progress': UpdateProgressPayload;
}

export type EventName = keyof EventMap;

/** 事件名常量（避免手写字符串） */
export const EVT = {
  messageNotice: 'wp://message-notice',
  accountChanged: 'wp://account-changed',
  lockChanged: 'wp://lock-changed',
  todosChanged: 'wp://todos-changed',
  islandView: 'wp://island-view',
  readProgress: 'wp://read-progress',
  readFinished: 'wp://read-finished',
  coverageChanged: 'wp://coverage-changed',
  toast: 'wp://toast',
  usageChanged: 'wp://usage-changed',
  connChanged: 'wp://conn-changed',
  settingsOpened: 'wp://settings-opened',
  settingsChanged: 'wp://settings-changed',
  openTodos: 'wp://tray-open-todos',
  selectView: 'wp://select-view',
  articlesChanged: 'wp://articles-changed',
  selectBucket: 'wp://select-bucket',
  onboardStep: 'wp://onboard-step',
  updateProgress: 'wp://update-progress',
} as const satisfies Record<string, EventName>;

// ---------------------------------------------------------------------------
// 命令表
// ---------------------------------------------------------------------------

/** 命令名 → 入参 / 出参。`client.ts` 与 `mock.ts` 都以它为唯一类型来源。 */
export interface InitialCandidate {
  id: string;
  title: string;
  day: string;
  runId: string;
  revision: number;
  updatedAt: string;
}

export interface ChatFileStatus {
  group: string | null;
  alias: string | null;
  changed: string | null;
  checked: string | null;
  problem: string | null;
  added: number;
}
export interface ChatFileBatch {
  group: string;
  privateChat: boolean;
  messages: Array<{ id:string; sender: string; sent: string; text: string }>;
  plain: string | null;
  skipped: number;
}

export interface CommandMap {
  chat_file: {
    args: { op: 'pick'|'enable'|'enableWithSources'|'stop'|'check'|'status'; token?: string; alias?: string };
    result: { status: ChatFileStatus; batch: ChatFileBatch | null; token: string | null };
  };
  // 配置与信息
  startup_preference: { args: { enabled?: boolean }; result: 'enabled' | 'disabled' | 'conflict' | 'blocked' | 'unconfirmed' };
  cfg_get: { args: Record<string, never>; result: ConfigView };
  cfg_patch: { args: { patch: ConfigPatch }; result: ConfigView };
  app_info: { args: Record<string, never>; result: AppInfo };
  update_check: { args: { manual?: boolean }; result: UpdateCheckView };
  update_install: { args: Record<string, never>; result: void };

  // 微信连接与密钥
  wx_detect: { args: Record<string, never>; result: WxDetect };
  /**
   * 成员手工指定聊天记录存放位置。
   *
   * - `path` 接受三种形态：`...\xwechat_files` 本身、它的父目录（如
   *   `D:\WeChat_files\Documents`）、或某个帐号目录；后端会规范化后存到本地设置。
   * - **传空串表示清除手动指定、回到自动探测**。
   * - 成功返回 void；成功后调用方需再调一次 `wx_detect` 取最新形态。
   * - 失败抛 `AppError`：目录不存在 → `NOT_FOUND`；目录存在但里面没有
   *   `xwechat_files` → `INVALID_ARG`（其 `detail` 是日常用语，可直接展示）。
   */
  wx_set_storage_root: { args: { path: string }; result: void };
  key_status: { args: Record<string, never>; result: KeyStatus };
  key_test_and_save: { args: { secret: string; baseUrl: string; model: string; protocol: ModelProtocol }; result: TestResult };
  key_clear: { args: Record<string, never>; result: void };

  // 群与选群
  groups_discover: { args: Record<string, never>; result: GroupView[] };
  groups_list: { args: Record<string, never>; result: GroupView[] };
  groups_apply: { args: { selections: GroupSelection[] }; result: GroupView[] };
  groups_purge_preview: { args: { groupId: string }; result: PurgePreview };
  groups_remove: { args: { groupId: string; purge: PurgeMode }; result: PurgeResult };

  // 读取与覆盖
  read_start: {
    args: { trigger: ReadTrigger; groupIds?: string[]; from?: IsoLocal; to?: IsoLocal };
    result: { runId: string };
  };
  read_cancel: { args: { runId: string }; result: void };
  read_state: { args: Record<string, never>; result: ReadStateView };
  coverage_list: { args: Record<string, never>; result: CoverageView[] };
  backup_transfer: { args: { restoreFile: boolean }; result: number | null };
  import_fixture: { args: { path: string }; result: { runId: string; count: number } };

  // 待办
  todo_list: {
    args: { bucket?: Bucket; includeDone?: boolean; limit?: number; offset?: number };
    result: TodoListResult;
  };
  todo_get: { args: { id: string }; result: TodoDetail };
  todo_complete: {
    args: { id: string; mode?: 'user' | 'confirmSuspected' };
    result: TodoDetail;
  };
  todo_undo: { args: { id: string }; result: TodoDetail };
  todo_reopen: { args: { id: string }; result: TodoDetail };
  todo_close: { args: { id: string }; result: TodoDetail };
  todo_postpone: {
    args: { id: string; preset?: '1h' | 'offWork' | 'tomorrowMorning'; until?: IsoLocal };
    result: TodoDetail;
  };
  todo_set_not_mine: { args: { id: string }; result: { ruleId: string } };
  todo_ignore_kind: {
    args: { id: string; scope: 'group' | 'account' };
    result: { ruleId: string; scope: string; affectedCount: number };
  };
  todo_revoke_rule: { args: { ruleId: string }; result: void };
  /**
   * 已记住的规则列表（「非我任务」「忽略此类」）。
   * 设计文档 5.1 未列出本命令；前端为了在设置里提供「撤销规则」入口而补充，
   * 需要后端补一条同名命令（返回项为 4.2 `RejectRule` 的 camelCase 视图）。
   */
  rules_list: { args: Record<string, never>; result: { items: RejectRuleView[] } };
  todo_accept_transfer: { args: { id: string }; result: TodoDetail };
  todo_reject_transfer: { args: { id: string }; result: TodoDetail };
  todo_create_manual: {
    args: { title: string; dueAtLocal?: IsoLocal; dueHasClock?: boolean; note?: string; chatKey?:string };
    result: TodoDetail;
  };
  todo_update: {
    args: {
      id: string;
      patch: {
        title?: string;
        dueAtLocal?: IsoLocal;
        dueHasClock?: boolean;
        ownerKind?: OwnerKind;
        note?: string;
        pinToTop?: boolean;
      };
    };
    result: TodoDetail;
  };
  todo_set_pinned_note: { args: { id: string; pinned: boolean }; result: TodoDetail };
  todo_reorder: { args: { ids: string[] }; result: void };
  todo_rebuild_from_message: {
    args: { messageId: number; title: string; dueAtLocal?: IsoLocal; dueHasClock?: boolean; replyDirection?: ReplyDirection };
    result: TodoDetail;
  };
  initial_review: { args: { runId?: string; selected?: InitialCandidate[] }; result: InitialCandidate[] };
  todo_canned_text: { args: { id: string; kind: 'group' | 'urge' }; result: { text: string } };

  // 消息
  library_preferences: {args:{selected?:string;alerts?:MessageAlerts;current?:string};result:ProfileState};
  library_notice: {args:Record<string,never>;result:number|null};
  library_integration: {
    args:{action:'status'|'interfaces'|'start'|'stop'|'copy'|'copyCertificate'|'rotate'|'filter'|'copyPush';current?:string;filter?:PushFilter;port?:number;push?:boolean;archives?:boolean;directory?:boolean;chatMedia?:boolean;mediaHosts?:string[];
      lan?:{host:string;peer:string;confirmed:true}};
    result:{running:boolean;port:number;push:boolean;archives:boolean;directory:boolean;chatMedia:boolean;mediaHosts:string[];connections:number;current:string;filter:PushFilter;mutedCount:number;
      interfaces?:{host:string;prefix:number}[];lan?:{host:string;peer:string;fingerprint:string}};
  };
  app_lock: { args: LockRequest; result: LockState };
  library_archive: {args:import('../library/archiveModel').ArchiveRequest;result:import('../library/archiveModel').ArchiveResult};
  library_media: {args:{handle:string;messageId?:number};result:ArrayBuffer};
  library_transcribe: {args:Uint8Array;result:string};
  library_voice_relay: {
    args: { request: { section:import('../library/archiveModel').ArchiveSection;handle:string;messageId?:number;
      send?:{ticket:string;consent:true;model:string} } };
    result: {endpoint:string;ticket:string;model:string}|{text:string};
  };
  library_glass: {args:{enabled:boolean};result:boolean};
  library_open: { args: Record<string, never>; result: void };
  library_catalog: { args: Record<string, never>; result: LibraryConversation[] };
  library_calendar: { args: { groupId: string; month: string }; result: LibraryCalendar };
  library_page: { args: {query: LibraryQuery; includePins?: boolean}; result: LibraryPage };
  library_star: { args: {id: number; enabled: boolean}; result: void };
  analytics_report: { args: {query: import('../library/analyticsTypes').AnalyticsQuery}; result: import('../library/analyticsTypes').AnalyticsReport };
  analytics_save: { args: {file: import('../library/analyticsTypes').AnalyticsSave}; result: boolean };
  library_table: { args: {request: import('../library/Directory').TableRequest}; result: import('../library/Directory').TableData|{name:string;rows:number}|null };
  library_directory: {args:{action:'refresh'|'clear'};result:{contacts:number;members:number;groups:number}};
  library_avatars: {
    args:{request:{action:'check';room:string}|{action:'download';ticket:string;consent:true}|{action:'cancel';ticket:string}};
    result:AvatarPlan|{saved:boolean}|null;
  };
  library_search_history: {args:{request:{action:'save';keyword:string;groupId?:string}|{action:'remove';id:number}|{action:'clear'}};result:number};
  library_export: { args: {request: import('../library/exportApi').ExportRequest}; result: unknown };
  assistant_open: { args: {scope: import('../library/assistantTypes').AssistantScope}; result: import('../library/assistantTypes').AssistantState };
  assistant_ask: { args: {request: import('../library/assistantTypes').AssistantRequest}; result: import('../library/assistantTypes').AssistantState };
  assistant_forget: { args: {request: import('../library/assistantTypes').AssistantForget}; result: import('../library/assistantTypes').AssistantState };
  msg_search: {
    args: {
      replyDirection?: ReplyDirection;
      groupId?: string;
      from?: IsoLocal;
      to?: IsoLocal;
      keyword?: string;
      limit?: number;
      offset?: number;
    };
    result: MsgSearchResult;
  };
  msg_get: { args: { id: number }; result: MsgDetail };
  msg_ignore_reply: { args: { id: number }; result: void };

  // 灵动岛与窗口
  articles_list: { args: { groupId?: string; status?: ArticleFetchStatus; keyword?: string; limit?: number; offset?: number }; result: ArticleListResult };
  article_get: { args: { url: string }; result: ArticleView };
  article_summarize: { args: { url: string; force?: boolean }; result: ArticleView };
  article_add_todo: { args: { url: string; title: string; dueAtLocal?: string; dueHasClock?: boolean }; result: TodoDetail };
  open_external_url: { args: { url: string }; result: void };
  island_state: { args: Record<string, never>; result: IslandView };
  island_layout: { args: IslandLayoutArgs; result: void };
  island_set_pinned: { args: { pinned: boolean }; result: void };
  island_set_mode: { args: { mode: DisplayMode }; result: void };
  island_show_panel: { args: { bucket?: Bucket; view?: PanelView; todoId?: string }; result: void };
  island_hide: { args: Record<string, never>; result: void };
  note_open: { args: { todoId: string }; result: void };
  note_close: { args: { todoId: string }; result: void };
  settings_open: { args: { section?: string }; result: void };

  // 提醒与诊断
  notify_pause: { args: { minutes?: number }; result: { paused: boolean; until?: IsoUtc } };
  notify_resume: { args: Record<string, never>; result: { paused: boolean } };
  notify_status: { args: Record<string, never>; result: NotifyStatus };
  diag_text: { args: Record<string, never>; result: { text: string } };
}

export type CommandName = keyof CommandMap;
export type CommandArgs<K extends CommandName> = CommandMap[K]['args'];
export type CommandResult<K extends CommandName> = CommandMap[K]['result'];

/** 命令名常量（组件层只引用这里，不手写字符串） */
export const CMD = {
  startupPreference: 'startup_preference',
  cfgGet: 'cfg_get',
  cfgPatch: 'cfg_patch',
  appInfo: 'app_info',
  updateCheck: 'update_check',
  updateInstall: 'update_install',
  wxDetect: 'wx_detect',
  wxSetStorageRoot: 'wx_set_storage_root',
  keyStatus: 'key_status',
  keyTestAndSave: 'key_test_and_save',
  keyClear: 'key_clear',
  groupsDiscover: 'groups_discover',
  groupsList: 'groups_list',
  groupsApply: 'groups_apply',
  groupsPurgePreview: 'groups_purge_preview',
  groupsRemove: 'groups_remove',
  readStart: 'read_start',
  readCancel: 'read_cancel',
  readState: 'read_state',
  coverageList: 'coverage_list',
  backupTransfer: 'backup_transfer',
  chatFile: 'chat_file',
  importFixture: 'import_fixture',
  todoList: 'todo_list',
  todoGet: 'todo_get',
  todoComplete: 'todo_complete',
  todoUndo: 'todo_undo',
  todoReopen: 'todo_reopen',
  todoClose: 'todo_close',
  todoPostpone: 'todo_postpone',
  todoSetNotMine: 'todo_set_not_mine',
  todoIgnoreKind: 'todo_ignore_kind',
  todoRevokeRule: 'todo_revoke_rule',
  rulesList: 'rules_list',
  todoAcceptTransfer: 'todo_accept_transfer',
  todoRejectTransfer: 'todo_reject_transfer',
  todoCreateManual: 'todo_create_manual',
  todoUpdate: 'todo_update',
  todoSetPinnedNote: 'todo_set_pinned_note',
  todoReorder: 'todo_reorder',
  todoRebuildFromMessage: 'todo_rebuild_from_message',
  initialReview: 'initial_review',
  todoCannedText: 'todo_canned_text',
  libraryPreferences: 'library_preferences',
  libraryNotice: 'library_notice',
  libraryIntegration: 'library_integration',
  appLock: 'app_lock',
  libraryArchive: 'library_archive',
  libraryMedia: 'library_media',
  libraryTranscribe: 'library_transcribe',
  libraryVoiceRelay: 'library_voice_relay',
  libraryGlass: 'library_glass',
  libraryOpen: 'library_open',
  libraryCatalog: 'library_catalog',
  libraryCalendar: 'library_calendar',
  libraryPage: 'library_page',
  libraryStar: 'library_star',
  analyticsReport: 'analytics_report',
  analyticsSave: 'analytics_save',
  libraryTable: 'library_table',
  libraryDirectory: 'library_directory',
  libraryAvatars: 'library_avatars',
  librarySearchHistory: 'library_search_history',
  libraryExport: 'library_export',
  assistantOpen: 'assistant_open',
  assistantAsk: 'assistant_ask',
  assistantForget: 'assistant_forget',
  msgSearch: 'msg_search',
  msgGet: 'msg_get',
  msgIgnoreReply: 'msg_ignore_reply',
  islandState: 'island_state',
  articlesList: 'articles_list',
  articleGet: 'article_get',
  articleSummarize: 'article_summarize',
  articleAddTodo: 'article_add_todo',
  openExternalUrl: 'open_external_url',
  islandLayout: 'island_layout',
  islandSetPinned: 'island_set_pinned',
  islandSetMode: 'island_set_mode',
  islandShowPanel: 'island_show_panel',
  islandHide: 'island_hide',
  noteOpen: 'note_open',
  noteClose: 'note_close',
  settingsOpen: 'settings_open',
  notifyPause: 'notify_pause',
  notifyResume: 'notify_resume',
  notifyStatus: 'notify_status',
  diagText: 'diag_text',
} as const satisfies Record<string, CommandName>;
