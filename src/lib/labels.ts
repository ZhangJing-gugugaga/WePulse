/**
 * 用户可见文案集中维护（一处维护，与 Rust `error.rs` 双向同源）。
 *
 * 纪律（设计文档 9.5）：
 * - 用户可见文案中不出现：模型、Token、API、数据库、SQLite、进程、端口、解密、DPAPI、AES。
 *   「密钥」允许（PRD 明确成员只粘贴自己的密钥）。
 * - 每个错误只给一个下一步。
 * - `tests/labels.test.ts` 会对本文件做禁用词断言。
 */

import type {
  AppError,
  Bucket,
  ConnState,
  ErrCode,
  GroupPhase,
  KeySource,
  Origin,
  TestKind,
  TodoStatus,
} from '../ipc/contract';

/** 错误码 → 日常用语 + 唯一下一步（与 5.3 表逐字一致） */
export const ERR_TEXT: Record<ErrCode, { userMessage: string; nextAction: string }> = {
  WX_NOT_LOGGED_IN: {
    userMessage: '请先打开并登录电脑版微信',
    nextAction: '登录后点「重新检测」',
  },
  WX_VERSION_UNSUPPORTED: {
    userMessage: '当前微信版本暂不支持',
    nextAction: '复制诊断信息发给管理员',
  },
  WX_KEY_UNAVAILABLE: {
    userMessage: '当前环境暂不支持自动读取微信记录',
    nextAction: '复制诊断信息发给管理员',
  },
  WX_DB_LOCKED: {
    userMessage: '微信正在写入记录，暂时读不了',
    nextAction: '稍后点「立即读取」重试',
  },
  WX_SNAPSHOT_FAILED: {
    userMessage: '没能复制出一份可用的聊天记录副本',
    nextAction: '复制诊断信息发给管理员',
  },
  WX_SCHEMA_UNSUPPORTED: {
    userMessage: '当前微信记录的结构暂不支持',
    nextAction: '复制诊断信息发给管理员',
  },
  WX_BLOCKED_BY_SECURITY: {
    userMessage: '读取被系统安全软件拦截',
    nextAction: '复制诊断信息发给管理员（手工待办不受影响）',
  },
  WX_NO_LOCAL_RECORD: {
    userMessage: '本机还没有这个群的记录',
    nextAction: '先在电脑版微信里打开该群，等同步后重试',
  },
  MODEL_NO_KEY: {
    userMessage: '还没有填写密钥',
    nextAction: '到「密钥与用量」粘贴密钥并点「测试」',
  },
  MODEL_AUTH: {
    userMessage: '密钥不对',
    nextAction: '重新复制密钥后再试',
  },
  MODEL_BALANCE: {
    userMessage: '余额不足，请充值后重试',
    nextAction: '充值后点「重试待分析」',
  },
  MODEL_RATE_LIMIT: {
    userMessage: '识别服务太忙，稍后自动重试',
    nextAction: '无需操作，积压会自动补',
  },
  MODEL_TIMEOUT: {
    userMessage: '识别服务没有响应',
    nextAction: '稍后自动重试',
  },
  MODEL_BAD_OUTPUT: {
    userMessage: '识别结果不可用，已转本地规则',
    nextAction: '无需操作，可点「重试待分析」',
  },
  QUOTA_LOCAL_CAP: {
    userMessage: '已达到今日估算上限',
    nextAction: '调整上限或明天自动恢复',
  },
  DB_ERROR: {
    userMessage: '本机数据读写出了点问题',
    nextAction: '复制诊断信息发给管理员',
  },
  NOT_FOUND: {
    userMessage: '这条内容已经不在了',
    nextAction: '刷新清单后再试',
  },
  INVALID_ARG: {
    userMessage: '填写的内容不合适',
    nextAction: '按提示修改后重试',
  },
  CANCELLED: {
    userMessage: '已取消',
    nextAction: '需要时重新发起',
  },
  UNKNOWN: {
    userMessage: '出了点问题，暂时没能完成',
    nextAction: '复制诊断信息发给管理员',
  },
};

/** 构造一个 AppError（mock 与前端兜底共用） */
export function makeAppError(code: ErrCode, detail?: string, retryable = false): AppError {
  const base = ERR_TEXT[code];
  const err: AppError = {
    code,
    userMessage: base.userMessage,
    nextAction: base.nextAction,
    retryable,
  };
  if (detail !== undefined) {
    err.detail = detail;
  }
  return err;
}

/** 连接状态 → 胶囊/顶栏可读文字 */
export const CONN_TEXT: Record<ConnState, string> = {
  ok: '已连接',
  disconnected: '微信已断开',
  unsupported: '当前微信版本暂不支持',
  noKey: '还没有填写密钥',
  balance: '余额不足',
};

/** 密钥测试四种结果（+ 兜底两种）的独立文案与唯一下一步 */
export const KEY_TEST_TEXT: Record<TestKind, { message: string; nextAction: string }> = {
  ok: { message: '可以使用', nextAction: '继续下一步' },
  auth: { message: '密钥不对', nextAction: '重新复制密钥后再试' },
  balance: { message: '余额不足', nextAction: '充值后点「重试」' },
  network: { message: '网络不通', nextAction: '检查网络后点「重试」' },
  badModel: { message: '当前识别服务不可用', nextAction: '复制诊断信息发给管理员' },
  unknown: { message: '没能完成测试', nextAction: '复制诊断信息发给管理员' },
};

/**
 * 密钥来源三态文案（只说来源状态，不点破机制，也不显示密钥任何字符）。
 * - env：开发环境注入 → 中性提示，成员不需要粘贴；
 * - dpapi：成员自己粘贴并保存 → 正常「已保存」；
 * - none：没有密钥 → 唯一入口是「粘贴密钥 → 测试」。
 */
export const KEY_SOURCE_TEXT: Record<KeySource, { status: string; hint: string }> = {
  env: {
    status: '当前使用开发环境注入的密钥',
    hint: '不需要再粘贴。想换成自己的密钥时，粘贴后点「测试」即可覆盖。',
  },
  dpapi: {
    status: '已保存',
    hint: '密钥只保存在这台电脑上。服务地址和默认设置由团队预置，你不需要改。',
  },
  none: {
    status: '还没有填写密钥',
    hint: '把团队发给你的密钥粘贴到下面，点「测试」。',
  },
};

/** 分组标签 */
export const BUCKET_LABEL: Record<Bucket, string> = {
  mine: '待我处理',
  followUp: '需跟进',
  confirm: '待确认',
  earlier: '较早',
  archived: '已完成',
};

/** 来源类型标签（详情与行内标注） */
export const ORIGIN_LABEL: Record<Origin, string> = {
  assigned: '指派',
  myPromise: '我的承诺',
  followUp: '需跟进',
  manual: '手工',
  rebuilt: '补建',
};

/** 状态标签（行内次级标签） */
export const STATUS_LABEL: Record<TodoStatus, string> = {
  open: '',
  confirmPending: '待确认',
  suspectDone: '疑似完成',
  suspectTransferred: '疑似已转派',
  done: '已完成',
  closed: '已关闭',
  rejected: '非我任务',
  archived: '已归档',
};

/** 读取阶段 → 日常用语 */
export const PHASE_LABEL: Record<GroupPhase, string> = {
  queued: '排队中',
  snapshot: '复制记录',
  decrypt: '读取内容',
  extract: '整理消息',
  persist: '保存',
  analyze: '识别任务',
  done: '已读完',
  failed: '没读完',
};

/** 通用按钮与提示 */
export const UI = {
  appName: 'WePulse',
  noTodo: '暂无待办',
  pin: '锁定展开',
  unpin: '取消锁定',
  quickAddPlaceholder: '随手记一件事，回车保存',
  readNow: '立即读取',
  reading: '正在读取',
  cancelRead: '停止读取',
  overdue: '已过期',
  today: '今天',
  tomorrow: '明天',
  yesterday: '昨天',
  timeUnknown: '时间未知',
  undo: '撤销',
  done: '完成',
  reopen: '重新打开',
  closeDirect: '直接关闭',
  postpone: '推迟',
  postpone1h: '1 小时后',
  postponeOffWork: '今天下班前',
  postponeTomorrow: '明天上午',
  postponeCustom: '自定义时间',
  notMine: '非我任务',
  isMine: '是我的',
  ignoreKind: '忽略此类',
  revokeRule: '撤销规则',
  confirmDone: '确认完成',
  stillDoing: '还在做',
  confirmTransferOut: '确认移出',
  stillMine: '还在我这儿',
  copyGroupName: '复制群名',
  copyUrge: '复制催办语',
  pinNote: '钉成便签',
  unpinNote: '关闭便签',
  backToList: '返回清单',
  archiveBeforeToday: '归档今天之前的',
  earlierEntry: '较早',
  doneEntry: '已完成',
  pendingAnalysis: '待分析',
  unconfirmed: '未经确认',
  copied: '已复制',
  copyFailed: '复制没成功，请手动选中复制',
  copyDiag: '复制诊断信息',
  diagCopied: '诊断信息已复制，发给管理员即可',
  draftKept: '草稿已保留',
  expandOldDays: '展开更早的一天',
  collapse: '收起',
  rebuilt: '补建为待办',
  playbackBadge: '回放',
  sampleBadge: '示例',
  retryPending: '重试待分析',
  searchGroupPlaceholder: '搜索群名',
  myNickname: '我在群里的昵称',
  firstReadRange: '首次读取范围',
  firstReadDays: '最近 {n} 天',
  paused: '已暂停',
  resume: '恢复提醒',
  pauseRemind: '暂停提醒',
  quit: '退出',
  settings: '连接与设置',
  openTodos: '打开待办',
} as const;

/** 一次性提示语（操作反馈） */
export const FEEDBACK = {
  completed: '已标记完成',
  undone: '已撤销',
  postponed: '已推迟提醒',
  closed: '已关闭',
  reopened: '已重新打开',
  saved: '已保存',
  ruleCreated: '已记住这条规则',
  ruleRevoked: '规则已撤销',
  noteOpened: '便签已钉到桌面',
  noteClosed: '便签已关闭',
  removedGroup: '已移除该群',
  archived: '已归档 {n} 条',
  rebuilt: '已补建为待办',
  readStarted: '开始读取',
  readCancelled: '已停止读取',
} as const;

/** 引导步骤标题 */
export const ONBOARD_TITLES: readonly string[] = [
  '看示例',
  '连接微信',
  '填写密钥',
  '选群与昵称',
  '开始读取',
];

/** 把任意未知异常归一为 AppError（前端兜底，保证界面永远只显示日常用语） */
export function toAppError(e: unknown): AppError {
  if (e && typeof e === 'object' && 'code' in e && 'userMessage' in e) {
    return e as AppError;
  }
  if (e && typeof e === 'object' && 'message' in e) {
    return makeAppError('UNKNOWN', String((e as { message: unknown }).message));
  }
  return makeAppError('UNKNOWN', String(e));
}
