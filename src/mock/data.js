/**
 * WePulse 原型 mock 数据与 mock 命令实现。
 *
 * 契约来源：CONTRACT.md §1 IPC 命令清单、§2 数据模型。
 * 这里实现的是「纯浏览器运行」时的后端替身：每个 wp_xxx 命令都有同名实现，
 * 输入输出结构与 Rust 侧 #[tauri::command] 完全一致，view 层不感知运行在哪。
 *
 * 全部数据为虚构示例，不含任何真实微信数据；不发起任何网络请求。
 */

// ─────────────────────────────────────────────────────────────
// 时间工具：让 mock 数据永远看起来是「刚刚发生的」
// ─────────────────────────────────────────────────────────────

const NOW = new Date();

function pad(n) {
  return String(n).padStart(2, '0');
}

/** 相对今天偏移 days 天的日期，格式 YYYY-MM-DD */
function dayKey(days = 0) {
  const d = new Date(NOW);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 相对现在偏移 minutes 分钟的 ISO 时间 */
function isoOffset(minutes = 0) {
  return new Date(NOW.getTime() + minutes * 60000).toISOString();
}

/** 相对现在偏移 minutes 分钟的「MM-DD HH:mm」 */
function clockOffset(minutes = 0) {
  const d = new Date(NOW.getTime() + minutes * 60000);
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 确定性伪随机，保证每次刷新热力图形状一致 */
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ─────────────────────────────────────────────────────────────
// 白名单群（PRD 2.1：仅勾选群进入采集，私聊与未勾选群本地直接跳过）
// ─────────────────────────────────────────────────────────────

export const GROUPS = [
  '华东交付 · 星海项目群',
  '云栖科技 × 我方实施对接',
  '供应商协同 · 26Q1 备料',
  '产品需求评审（内部）',
  '研发周会 · 后端组',
  '客户成功 · 售后值班',
];

// ─────────────────────────────────────────────────────────────
// 1. wp_get_status
// ─────────────────────────────────────────────────────────────

let status = {
  tray: 'idle',
  wechat_connected: true,
  scanned_groups: 6,
  scanned_messages: 842,
  last_scan: isoOffset(-14),
  cost_today: 1.28,
  cost_month: 23.64,
  cost_limit_month: 50,
  version: '0.1.0-proto',
};

// ─────────────────────────────────────────────────────────────
// 3/4/5. 待办
// ─────────────────────────────────────────────────────────────

let todos = [
  {
    id: 'td-101',
    title: '确认星海二期验收清单并回传签字版',
    detail:
      '陈默在群里点名要一份带签字页的验收清单 PDF，原话是「客户下午三点开会要过一遍」。清单目前停在 11 项，缺「接口联调记录」和「压力测试报告」两项附件。',
    status: '待我处理',
    source_group: '华东交付 · 星海项目群',
    source_sender: '陈默',
    priority: 'high',
    ddl: `${dayKey(1)} 15:00`,
    pinned: true,
    context: [
      { sender: '陈默', time: clockOffset(-196), text: '二期验收清单今天能出吗？客户下午三点开会要过一遍' },
      { sender: '我', time: clockOffset(-191), text: '在补附件，还差联调记录和压测报告两项' },
      { sender: '陈默', time: clockOffset(-188), text: '那两项我这边有，@你 稍后发你，签字页别漏了' },
      { sender: '林妍', time: clockOffset(-120), text: '联调记录我放共享盘了，路径在群公告里' },
    ],
  },
  {
    id: 'td-102',
    title: '补一份云栖接口鉴权的时序图',
    detail:
      '云栖侧安全评审卡在「双 Token 刷新谁先失效」这一问。评审要求看到完整时序，光有文字说明过不了。',
    status: '待我处理',
    source_group: '云栖科技 × 我方实施对接',
    source_sender: '周宇',
    priority: 'high',
    ddl: `${dayKey(2)} 12:00`,
    pinned: false,
    context: [
      { sender: '周宇', time: clockOffset(-340), text: '安全评审要一份鉴权时序图，双 Token 那段得画清楚' },
      { sender: '我', time: clockOffset(-336), text: '收到，我这边出' },
      { sender: '周宇', time: clockOffset(-90), text: '评审改到周四了，图最好明天中午前给到' },
    ],
  },
  {
    id: 'td-103',
    title: '王芳：11 月差旅报销缺两张车票',
    detail:
      '财务退回了 11 月差旅单，缺 11-08 与 11-15 两张高铁票。补齐后重新提交即可，不涉及金额变更。',
    status: '待我处理',
    source_group: '研发周会 · 后端组',
    source_sender: '王芳',
    priority: 'normal',
    ddl: `${dayKey(4)} 18:00`,
    pinned: false,
    context: [
      { sender: '王芳', time: clockOffset(-420), text: '11 月差旅单被退了，缺 11-08 和 11-15 两张车票' },
      { sender: '王芳', time: clockOffset(-418), text: '补上重新提就行，金额不用改' },
    ],
  },
  {
    id: 'td-104',
    title: '林妍承诺周五前给出部署手册初稿',
    detail:
      '林妍在周会上认领了部署手册，口头承诺周五前出初稿。这条属于「他人承诺」，我方只需跟进，不需要自己写。',
    status: '需跟进',
    source_group: '研发周会 · 后端组',
    source_sender: '林妍',
    priority: 'normal',
    ddl: `${dayKey(3)} 18:00`,
    pinned: false,
    context: [
      { sender: '林妍', time: clockOffset(-1500), text: '部署手册我来写，周五前给初稿' },
      { sender: '我', time: clockOffset(-1498), text: '好，评审时间我们定在下周二' },
    ],
  },
  {
    id: 'td-105',
    title: '赵启明：26Q1 备料清单还差 3 项未确认',
    detail:
      '备料清单共 17 项，14 项已确认。剩下「工业级 SSD」「机柜导轨」「冗余电源」三项供应商还没回价，卡住整体下单。',
    status: '需跟进',
    source_group: '供应商协同 · 26Q1 备料',
    source_sender: '赵启明',
    priority: 'normal',
    ddl: `${dayKey(5)} 18:00`,
    pinned: false,
    context: [
      { sender: '赵启明', time: clockOffset(-610), text: '备料清单还差三项没回价：工业级 SSD、机柜导轨、冗余电源' },
      { sender: '赵启明', time: clockOffset(-605), text: '这三项不回价，整单下不去' },
      { sender: '我', time: clockOffset(-600), text: '我去催一下供应商' },
    ],
  },
  {
    id: 'td-106',
    title: '孙丽：售后值班轮换表需要我确认',
    detail:
      '孙丽发了春节值班轮换草案，把我排在初三。需要在周五前回复是否可行，否则她按草案上报。',
    status: '需跟进',
    source_group: '客户成功 · 售后值班',
    source_sender: '孙丽',
    priority: 'high',
    ddl: `${dayKey(2)} 18:00`,
    pinned: false,
    context: [
      { sender: '孙丽', time: clockOffset(-250), text: '春节值班轮换草案发群里了，@你 排在初三' },
      { sender: '孙丽', time: clockOffset(-248), text: '周五前给个准话，我好上报' },
    ],
  },
  {
    id: 'td-107',
    title: '发票已开出（王芳在群内回复）',
    detail:
      '王芳回复「发票已开出，单号 2611037」。系统检测到任务提出人已确认，标记为疑似完成，等你一键归档。',
    status: '疑似完成',
    source_group: '研发周会 · 后端组',
    source_sender: '王芳',
    priority: 'low',
    ddl: null,
    pinned: false,
    context: [
      { sender: '我', time: clockOffset(-900), text: '11 月服务费发票什么时候能开？' },
      { sender: '王芳', time: clockOffset(-60), text: '发票已开出，单号 2611037' },
    ],
  },
  {
    id: 'td-108',
    title: '星海一期尾款对账已完成',
    detail: '尾款 12.8 万已到账，对账单双方确认无误。',
    status: '已归档',
    source_group: '华东交付 · 星海项目群',
    source_sender: '陈默',
    priority: 'low',
    ddl: null,
    pinned: false,
    context: [{ sender: '陈默', time: clockOffset(-4200), text: '尾款已到账，对账单确认无误' }],
  },
  {
    id: 'td-109',
    title: '云栖测试环境白名单已开通',
    detail: '周宇确认测试环境白名单已放行，可以开始联调。',
    status: '已归档',
    source_group: '云栖科技 × 我方实施对接',
    source_sender: '周宇',
    priority: 'low',
    ddl: null,
    pinned: false,
    context: [{ sender: '周宇', time: clockOffset(-5100), text: '白名单开通了，可以开始联调' }],
  },
];

let todoSeq = 110;

// ─────────────────────────────────────────────────────────────
// 6. 话题聚合
// ─────────────────────────────────────────────────────────────

const topics = [
  {
    id: 'tp-01',
    title: '星海二期上线时间是否要再压一周',
    group: '华东交付 · 星海项目群',
    consensus: [
      '二期功能范围不再变更，冻结在当前迭代清单',
      '客户接受分批上线，先上「工单流转」，再上「数据看板」',
      '验收清单由我方出，客户只做签字确认',
    ],
    disagreements: [
      '上线日期：客户坚持 12-26，我方评估最早 01-02，差 5 个工作日',
      '压测报告由谁出：我方主张第三方，客户希望我方自测加客户抽检',
    ],
    risks: [
      '压测报告若走第三方，排期至少再加 4 个工作日',
      '客户侧接口人下周三起休假，决策链会断档',
    ],
    heat: 86,
    updated: clockOffset(-48),
  },
  {
    id: 'tp-02',
    title: '云栖接口鉴权方案选型',
    group: '云栖科技 × 我方实施对接',
    consensus: [
      '放弃 Session 方案，统一走双 Token（Access + Refresh）',
      'Access Token 有效期定为 30 分钟，Refresh 7 天',
    ],
    disagreements: [
      'Refresh Token 是否绑定设备指纹：云栖安全组要求绑，我方认为会破坏多端登录',
      '失效后由谁发起重试：网关层还是业务层',
    ],
    risks: [
      '安全评审只给一次机会，材料不齐会被整体打回',
      '云栖网关版本较旧，可能不支持 Token 续期透传',
    ],
    heat: 71,
    updated: clockOffset(-95),
  },
  {
    id: 'tp-03',
    title: '26Q1 备料与供应商交期',
    group: '供应商协同 · 26Q1 备料',
    consensus: [
      '17 项物料中 14 项已确认价格与交期',
      '工业级 SSD 接受涨价 6%，换取提前一周交货',
    ],
    disagreements: ['机柜导轨是否需要国产替代：采购倾向国产，工程倾向维持原型号'],
    risks: ['冗余电源供应商产能紧张，1 月中旬前只有 60% 保障', '三项未回价导致整单无法下达'],
    heat: 58,
    updated: clockOffset(-180),
  },
  {
    id: 'tp-04',
    title: '售后值班轮换与响应时长',
    group: '客户成功 · 售后值班',
    consensus: ['值班改为双人轮换，单人值班取消', 'P1 故障响应时长从 2 小时压到 1 小时'],
    disagreements: ['春节值班是否算调休：目前口头答应，制度上没写'],
    risks: ['初三值班人选未定，草案周五前必须上报'],
    heat: 44,
    updated: clockOffset(-210),
  },
];

// ─────────────────────────────────────────────────────────────
// 7/8. 关键人物
// ─────────────────────────────────────────────────────────────

const persons = [
  { wxid: 'wxid_chenmo88', name: '陈默', groups: ['华东交付 · 星海项目群', '客户成功 · 售后值班'], mentions: 37 },
  { wxid: 'wxid_zhouyu03', name: '周宇', groups: ['云栖科技 × 我方实施对接', '研发周会 · 后端组'], mentions: 29 },
  { wxid: 'wxid_zhaoqm01', name: '赵启明', groups: ['供应商协同 · 26Q1 备料'], mentions: 18 },
  { wxid: 'wxid_linyan07', name: '林妍', groups: ['研发周会 · 后端组', '华东交付 · 星海项目群'], mentions: 24 },
  { wxid: 'wxid_wangfang', name: '王芳', groups: ['研发周会 · 后端组'], mentions: 12 },
  { wxid: 'wxid_sunli05', name: '孙丽', groups: ['客户成功 · 售后值班'], mentions: 15 },
];

const personFocus = {
  wxid_chenmo88: {
    wxid: 'wxid_chenmo88',
    name: '陈默',
    repeated: [
      { text: '验收清单要带签字页，别漏了', group: '华东交付 · 星海项目群', count: 5 },
      { text: '客户下午三点开会，材料中午前给到', group: '华东交付 · 星海项目群', count: 4 },
      { text: 'P1 响应时长能不能压到 1 小时', group: '客户成功 · 售后值班', count: 2 },
    ],
    todos: ['确认星海二期验收清单并回传签字版'],
  },
  wxid_zhouyu03: {
    wxid: 'wxid_zhouyu03',
    name: '周宇',
    repeated: [
      { text: '双 Token 那段得画清楚时序', group: '云栖科技 × 我方实施对接', count: 4 },
      { text: '安全评审只给一次机会', group: '云栖科技 × 我方实施对接', count: 3 },
      { text: '白名单已经放行，可以联调', group: '云栖科技 × 我方实施对接', count: 2 },
    ],
    todos: ['补一份云栖接口鉴权的时序图'],
  },
  wxid_zhaoqm01: {
    wxid: 'wxid_zhaoqm01',
    name: '赵启明',
    repeated: [
      { text: '还差三项没回价，整单下不去', group: '供应商协同 · 26Q1 备料', count: 6 },
      { text: 'SSD 涨价 6% 可以接受，但要提前一周', group: '供应商协同 · 26Q1 备料', count: 3 },
    ],
    todos: ['赵启明：26Q1 备料清单还差 3 项未确认'],
  },
  wxid_linyan07: {
    wxid: 'wxid_linyan07',
    name: '林妍',
    repeated: [
      { text: '部署手册我来写，周五前给初稿', group: '研发周会 · 后端组', count: 3 },
      { text: '联调记录我放共享盘了', group: '华东交付 · 星海项目群', count: 2 },
    ],
    todos: ['林妍承诺周五前给出部署手册初稿'],
  },
  wxid_wangfang: {
    wxid: 'wxid_wangfang',
    name: '王芳',
    repeated: [
      { text: '发票已开出，单号在群里', group: '研发周会 · 后端组', count: 4 },
      { text: '补上重新提就行，金额不用改', group: '研发周会 · 后端组', count: 2 },
    ],
    todos: ['王芳：11 月差旅报销缺两张车票'],
  },
  wxid_sunli05: {
    wxid: 'wxid_sunli05',
    name: '孙丽',
    repeated: [
      { text: '值班改成双人轮换，单人取消', group: '客户成功 · 售后值班', count: 3 },
      { text: '周五前给个准话，我好上报', group: '客户成功 · 售后值班', count: 2 },
    ],
    todos: ['孙丽：售后值班轮换表需要我确认'],
  },
};

// ─────────────────────────────────────────────────────────────
// 9/10. 灵感墙
// ─────────────────────────────────────────────────────────────

let inspirations = [
  {
    id: 'in-01',
    title: 'B 端交付项目的验收清单该怎么写：11 项必含条目',
    platform: '公众号',
    url: 'https://example.invalid/mp/acceptance-checklist',
    score: 9,
    recommend_by: '林妍',
    recommend_quote: '这篇里的「附件齐套性」一条，正好是我们二期卡住的地方，建议对着改一遍清单',
    insight: '验收清单的价值不在条目多，在于每条都能回答「谁签字、凭什么签字」。缺附件的条目等于没写。',
    topic_dir: '交付管理/验收与签字',
    archived: false,
  },
  {
    id: 'in-02',
    title: 'SQLite FTS5 全文检索实战：中文分词与前缀匹配',
    platform: 'B站',
    url: 'https://example.invalid/bili/fts5-cn',
    score: 8,
    recommend_by: '周宇',
    recommend_quote: '讲中文分词那一段很实在，我们搜索卡顿就是没做前缀索引',
    insight: 'FTS5 的 trigram 分词对中文短查询更稳，代价是索引体积翻倍；群聊场景查询短，值。',
    topic_dir: '技术/本地检索',
    archived: false,
  },
  {
    id: 'in-03',
    title: '2026 企业级 AI 助手落地成本报告：Token 单价与降级策略',
    platform: '研报',
    url: 'https://example.invalid/report/ai-cost-2026',
    score: 9,
    recommend_by: '陈默',
    recommend_quote: '里面提到「先停灵感抓取、保核心待办」的降级顺序，跟我们现在想的一样',
    insight: '成本失控的根因不是单价高，是把低价值调用和高价值调用混在一个池子里。分级降级比限额更有效。',
    topic_dir: 'AI 成本/降级策略',
    archived: false,
  },
  {
    id: 'in-04',
    title: '某头部 SaaS 厂商调整定价：按用量计费成主流',
    platform: '新闻',
    url: 'https://example.invalid/news/saas-pricing',
    score: 6,
    recommend_by: '孙丽',
    recommend_quote: '可以看看他们怎么设计用量上限提示的',
    insight: '按用量计费后，客户对「看不见的消耗」更敏感，账单透明度直接影响续约。',
    topic_dir: '行业/定价趋势',
    archived: false,
  },
  {
    id: 'in-05',
    title: '微信生态合规要点：只读、不落盘、不外发',
    platform: '公众号',
    url: 'https://example.invalid/mp/compliance',
    score: 7,
    recommend_by: '王芳',
    recommend_quote: '合规红线都在这了，白名单隔离那节建议截图存档',
    insight: '「只读」不是功能描述而是合规前提：一旦写入或外发，风险等级完全不同。',
    topic_dir: '合规/数据隔离',
    archived: true,
  },
  {
    id: 'in-06',
    title: '双 Token 鉴权的四种失效场景与重试策略',
    platform: 'B站',
    url: 'https://example.invalid/bili/double-token',
    score: 8,
    recommend_by: '周宇',
    recommend_quote: '云栖那个安全评审问题，这视频第 12 分钟直接给了答案',
    insight: '并发请求同时触发刷新是最容易出错的场景，必须在网关层做单飞（single-flight）合并。',
    topic_dir: '技术/鉴权',
    archived: true,
  },
];

// ─────────────────────────────────────────────────────────────
// 11. 热力图：14 天 × 24 小时 × 6 群
// ─────────────────────────────────────────────────────────────

function buildHeatmap() {
  const rnd = seeded(20261210);
  const cells = [];
  // 每个群的「性格」：基础活跃度 + 高峰时段
  const profiles = [
    { group: GROUPS[0], base: 3.2, peak: [10, 11, 15, 16], boost: 1.5 },
    { group: GROUPS[1], base: 2.4, peak: [14, 15, 17], boost: 1.3 },
    { group: GROUPS[2], base: 1.5, peak: [9, 10], boost: 1.2 },
    { group: GROUPS[3], base: 2.0, peak: [14, 15, 16], boost: 1.4 },
    { group: GROUPS[4], base: 1.8, peak: [10, 11], boost: 1.2 },
    { group: GROUPS[5], base: 1.2, peak: [20, 21], boost: 1.6 },
  ];
  for (let d = -13; d <= 0; d += 1) {
    const date = dayKey(d);
    const weekday = new Date(`${date}T00:00:00`).getDay();
    const isWeekend = weekday === 0 || weekday === 6;
    // 12-03（d = -7）那天全群炸锅：星海二期范围变更会议
    const isBurst = d === -7;
    for (const p of profiles) {
      for (let h = 0; h < 24; h += 1) {
        let v = p.base;
        if (p.peak.includes(h)) v *= p.boost;
        if (h < 8 || h > 22) v *= 0.15;
        if (isWeekend) v *= 0.3;
        if (isBurst && h >= 14 && h <= 17) v *= 3.4;
        const count = Math.max(0, Math.round(v * (0.4 + rnd() * 1.2)));
        cells.push({ date, hour: h, group: p.group, count });
      }
    }
  }
  return cells;
}

const heatmap = buildHeatmap();

// ─────────────────────────────────────────────────────────────
// 12. 跨群搜索语料
// ─────────────────────────────────────────────────────────────

const searchCorpus = [
  { id: 'sh-01', group: GROUPS[0], sender: '陈默', time: clockOffset(-196), text: '二期验收清单今天能出吗？客户下午三点开会要过一遍' },
  { id: 'sh-02', group: GROUPS[0], sender: '我', time: clockOffset(-191), text: '在补附件，还差联调记录和压测报告两项' },
  { id: 'sh-03', group: GROUPS[0], sender: '陈默', time: clockOffset(-188), text: '那两项我这边有，稍后发你，签字页别漏了' },
  { id: 'sh-04', group: GROUPS[0], sender: '林妍', time: clockOffset(-120), text: '联调记录我放共享盘了，路径在群公告里' },
  { id: 'sh-05', group: GROUPS[0], sender: '陈默', time: clockOffset(-110), text: '上线日期客户坚持 12-26，我们评估最早 01-02，差 5 个工作日' },
  { id: 'sh-06', group: GROUPS[0], sender: '陈默', time: clockOffset(-4200), text: '尾款已到账，对账单确认无误' },
  { id: 'sh-07', group: GROUPS[1], sender: '周宇', time: clockOffset(-340), text: '安全评审要一份鉴权时序图，双 Token 那段得画清楚' },
  { id: 'sh-08', group: GROUPS[1], sender: '周宇', time: clockOffset(-90), text: '评审改到周四了，图最好明天中午前给到' },
  { id: 'sh-09', group: GROUPS[1], sender: '周宇', time: clockOffset(-88), text: 'Access Token 有效期定 30 分钟，Refresh 7 天，这个已经和客户对齐了' },
  { id: 'sh-10', group: GROUPS[1], sender: '我', time: clockOffset(-80), text: 'Refresh Token 绑设备指纹这条我不同意，会破坏多端登录' },
  { id: 'sh-11', group: GROUPS[1], sender: '周宇', time: clockOffset(-5100), text: '白名单开通了，可以开始联调' },
  { id: 'sh-12', group: GROUPS[2], sender: '赵启明', time: clockOffset(-610), text: '备料清单还差三项没回价：工业级 SSD、机柜导轨、冗余电源' },
  { id: 'sh-13', group: GROUPS[2], sender: '赵启明', time: clockOffset(-605), text: '这三项不回价，整单下不去' },
  { id: 'sh-14', group: GROUPS[2], sender: '赵启明', time: clockOffset(-400), text: 'SSD 涨价 6% 可以接受，但要提前一周交货' },
  { id: 'sh-15', group: GROUPS[2], sender: '我', time: clockOffset(-395), text: '冗余电源 1 月中旬前只有 60% 保障，得提前跟客户打招呼' },
  { id: 'sh-16', group: GROUPS[3], sender: '林妍', time: clockOffset(-720), text: '二期功能范围不再变更，冻结在当前迭代清单' },
  { id: 'sh-17', group: GROUPS[3], sender: '我', time: clockOffset(-715), text: '分批上线可以，先上工单流转，再上数据看板' },
  { id: 'sh-18', group: GROUPS[3], sender: '林妍', time: clockOffset(-700), text: '压测报告走第三方的话，排期至少再加 4 个工作日' },
  { id: 'sh-19', group: GROUPS[4], sender: '林妍', time: clockOffset(-1500), text: '部署手册我来写，周五前给初稿' },
  { id: 'sh-20', group: GROUPS[4], sender: '王芳', time: clockOffset(-420), text: '11 月差旅单被退了，缺 11-08 和 11-15 两张车票' },
  { id: 'sh-21', group: GROUPS[4], sender: '王芳', time: clockOffset(-418), text: '补上重新提就行，金额不用改' },
  { id: 'sh-22', group: GROUPS[4], sender: '王芳', time: clockOffset(-60), text: '发票已开出，单号 2611037' },
  { id: 'sh-23', group: GROUPS[5], sender: '孙丽', time: clockOffset(-250), text: '春节值班轮换草案发群里了，排在初三' },
  { id: 'sh-24', group: GROUPS[5], sender: '孙丽', time: clockOffset(-248), text: '周五前给个准话，我好上报' },
  { id: 'sh-25', group: GROUPS[5], sender: '孙丽', time: clockOffset(-240), text: '值班改成双人轮换，单人值班取消，P1 响应压到 1 小时' },
  { id: 'sh-26', group: GROUPS[5], sender: '陈默', time: clockOffset(-230), text: 'P1 响应时长能不能压到 1 小时？客户上次投诉过一次' },
  { id: 'sh-27', group: GROUPS[0], sender: '陈默', time: clockOffset(-170), text: '验收清单里的「接口联调记录」必须附原始日志，截图不算' },
  { id: 'sh-28', group: GROUPS[0], sender: '我', time: clockOffset(-165), text: '明白，验收当天我把联调日志一起打包进去' },
  { id: 'sh-29', group: GROUPS[0], sender: '林妍', time: clockOffset(-160), text: '验收清单我按 11 项排好了，附件齐套性那一栏单独标出来' },
  { id: 'sh-30', group: GROUPS[3], sender: '林妍', time: clockOffset(-690), text: '上线日期这条我建议不要硬压，压测报告出不来就是出不来' },
  { id: 'sh-31', group: GROUPS[3], sender: '我', time: clockOffset(-685), text: '上线可以分批，工单流转先上，数据看板往后放两周' },
  { id: 'sh-32', group: GROUPS[1], sender: '周宇', time: clockOffset(-75), text: '双 Token 刷新那块，并发请求会同时触发，网关层得做单飞' },
  { id: 'sh-33', group: GROUPS[1], sender: '我', time: clockOffset(-70), text: 'Refresh Token 绑设备指纹这条我保留意见，多端登录会废掉' },
  { id: 'sh-34', group: GROUPS[4], sender: '王芳', time: clockOffset(-55), text: '11 月服务费发票已开出，需要报销的同事把单号记一下' },
  { id: 'sh-35', group: GROUPS[2], sender: '赵启明', time: clockOffset(-380), text: '报价单第 3 页折扣我改成 8.2 折了，实施服务那一栏' },
  { id: 'sh-36', group: GROUPS[2], sender: '我', time: clockOffset(-376), text: '上周邮件里写的是 8.5 折，报价单这个数对不上，我核一下' },
];

// ─────────────────────────────────────────────────────────────
// 14. 周报 / 月报
// ─────────────────────────────────────────────────────────────

function buildReport(period) {
  const range =
    period === 'week'
      ? `${dayKey(-6)} ~ ${dayKey(0)}`
      : `${dayKey(-29)} ~ ${dayKey(0)}`;

  const done =
    period === 'week'
      ? [
          '星海二期验收清单补齐 11 项，缺 2 项附件待客户侧提供',
          '云栖测试环境白名单开通，联调已启动',
          '11 月服务费发票开具完成（单号 2611037）',
          '26Q1 备料清单 17 项中 14 项完成确认',
        ]
      : [
          '星海一期尾款 12.8 万到账，对账完成',
          '星海二期功能范围冻结，验收清单定稿',
          '云栖鉴权方案从 Session 切换到双 Token',
          '售后值班改为双人轮换，P1 响应时长压到 1 小时',
          '11 月服务费发票开具完成（单号 2611037）',
          '26Q1 备料清单 17 项中 14 项完成确认',
        ];

  const conclusions =
    period === 'week'
      ? [
          '上线日期是本周最大分歧：客户坚持 12-26，我方评估 01-02，差 5 个工作日',
          '压测报告若走第三方，排期至少再加 4 个工作日，这是上线日期的真正约束',
          '三项物料未回价已经卡住整单下达，采购侧需要一次升级沟通',
        ]
      : [
          '本月三个项目的共同瓶颈是「附件齐套性」，不是开发进度',
          '客户侧决策链在节假日前后会断档，重要节点应提前一周锁人',
          'AI 消耗集中在话题洞察与灵感抓取，两项合计占本月 61%',
        ];

  const top_collaborators =
    period === 'week'
      ? [
          { name: '陈默', count: 14 },
          { name: '周宇', count: 11 },
          { name: '林妍', count: 9 },
          { name: '赵启明', count: 6 },
        ]
      : [
          { name: '陈默', count: 52 },
          { name: '周宇', count: 41 },
          { name: '林妍', count: 33 },
          { name: '赵启明', count: 27 },
          { name: '孙丽', count: 18 },
        ];

  const title = period === 'week' ? '周报' : '月报';
  const markdown = [
    `# WePulse ${title}（${range}）`,
    '',
    '## 本期完成',
    ...done.map((d) => `- ${d}`),
    '',
    '## 核心结论',
    ...conclusions.map((c, i) => `${i + 1}. ${c}`),
    '',
    '## 高频协作对象',
    ...top_collaborators.map((c) => `- ${c.name}（${c.count} 次）`),
    '',
    '## 待跟进',
    '- 星海二期上线日期分歧未收敛',
    '- 冗余电源 1 月中旬前只有 60% 保障',
    '',
    '> 本报告由 WePulse 本地生成，数据来源为白名单群只读采集。',
  ].join('\n');

  return { period, range, done, conclusions, top_collaborators, markdown };
}

// ─────────────────────────────────────────────────────────────
// 15/16. 设置
// ─────────────────────────────────────────────────────────────

let settings = {
  dock_mode: 'island',
  opacity: 85,
  screen_shield: true,
  sensitivity: 'balanced',
  scan_start: 9,
  scan_end: 22,
  cost_limit_month: 50,
  interest_radar: '盯着群里提到竞品动态、新政策或 AI 新工具的讨论',
  link_score_min: 7,
  keyword_must: ['验收', '报价', '合同', '上线'],
  keyword_block: ['接龙', '早安', '抢红包'],
};

// ─────────────────────────────────────────────────────────────
// mock 命令实现（与 CONTRACT.md §1 一一对应）
// ─────────────────────────────────────────────────────────────

const clone = (v) => JSON.parse(JSON.stringify(v));

/** 模拟网络/IO 延迟，让加载态可见。原型阶段固定 120–260ms。 */
function delay(ms = 180) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function todoById(id) {
  return todos.find((t) => t.id === id);
}

function exportContent(ids, format) {
  const hits = searchCorpus.filter((h) => ids.includes(h.id));
  const rows = hits.length ? hits : searchCorpus.slice(0, 3);
  const stamp = dayKey(0).replace(/-/g, '');

  if (format === 'csv') {
    const head = '群,发言人,时间,内容';
    const body = rows.map((r) => [r.group, r.sender, r.time, r.text].map((c) => `"${String(c).replace(/"/g, '""')}"`).join(','));
    return { filename: `wepulse-片段-${stamp}.csv`, content: [head, ...body].join('\n') };
  }

  if (format === 'html') {
    const trs = rows
      .map(
        (r) =>
          `    <tr><td>${r.group}</td><td>${r.sender}</td><td>${r.time}</td><td>${r.text}</td></tr>`,
      )
      .join('\n');
    const content = [
      '<!doctype html>',
      '<html lang="zh-CN"><head><meta charset="utf-8">',
      `<title>WePulse 片段导出 ${stamp}</title>`,
      '<style>body{font-family:system-ui,sans-serif;padding:24px;color:#101824}table{border-collapse:collapse;width:100%}th,td{border:1px solid #D9E0EA;padding:8px 12px;text-align:left;font-size:14px}th{background:#EDF1F6}</style>',
      '</head><body>',
      `<h1>WePulse 片段导出</h1><p>导出时间：${clockOffset(0)}</p>`,
      '<table><thead><tr><th>群</th><th>发言人</th><th>时间</th><th>内容</th></tr></thead><tbody>',
      trs,
      '</tbody></table></body></html>',
    ].join('\n');
    return { filename: `wepulse-片段-${stamp}.html`, content };
  }

  const md = [
    `# WePulse 片段导出`,
    '',
    `导出时间：${clockOffset(0)}`,
    '',
    ...rows.map((r) => `- **${r.sender}**（${r.group} · ${r.time}）：${r.text}`),
    '',
  ].join('\n');
  return { filename: `wepulse-片段-${stamp}.md`, content };
}

const handlers = {
  async wp_get_status() {
    await delay(120);
    return clone(status);
  },

  async wp_scan_now({ hours = 24 } = {}) {
    await delay(900);
    const before = todos.length;
    // 回溯扫描会补进一条新的待办，让状态变化可见
    const newTodo = {
      id: `td-${todoSeq++}`,
      title: `回溯 ${hours} 小时：林妍提到部署手册评审定在下周二`,
      detail: '回溯扫描在研发周会历史消息里发现一条被水位线漏掉的指派：部署手册评审定在下周二，需要提前准备评审材料。',
      status: '待我处理',
      source_group: '研发周会 · 后端组',
      source_sender: '林妍',
      priority: 'normal',
      ddl: `${dayKey(6)} 18:00`,
      pinned: false,
      context: [
        { sender: '林妍', time: clockOffset(-hours * 60), text: '部署手册评审定在下周二，大家提前看下' },
      ],
    };
    todos = [newTodo, ...todos];
    status = {
      ...status,
      tray: 'idle',
      scanned_messages: status.scanned_messages + Math.round(hours * 37),
      last_scan: isoOffset(0),
    };
    return {
      new_todos: todos.length - before,
      scanned_messages: Math.round(hours * 37),
      window_overlap_min: 12,
      skipped_silent: false,
    };
  },

  async wp_list_todos() {
    await delay(160);
    return clone(todos);
  },

  async wp_update_todo({ id, action }) {
    await delay(140);
    const t = todoById(id);
    if (!t) throw new Error('这条待办已经不在看板里了');
    switch (action) {
      case 'done':
        t.status = '已归档';
        t.pinned = false;
        break;
      case 'pin':
        t.pinned = !t.pinned;
        break;
      case 'not_mine':
        t.status = '已归档';
        t.pinned = false;
        t.detail = `${t.detail}\n\n【纠偏】已标记为「非我任务」，同类规则已沉淀到本地过滤规则。`;
        break;
      case 'defer':
        t.status = '需跟进';
        t.ddl = `${dayKey(2)} 18:00`;
        break;
      case 'archive':
        t.status = '已归档';
        t.pinned = false;
        break;
      default:
        throw new Error(`未知的待办操作：${action}`);
    }
    return clone(t);
  },

  async wp_add_todo({ text }) {
    await delay(140);
    const title = String(text || '').trim();
    if (!title) throw new Error('待办内容不能为空');
    const t = {
      id: `td-${todoSeq++}`,
      title,
      detail: '手动新增的待办，不来自任何群消息。',
      status: '待我处理',
      source_group: '手动新增',
      source_sender: '我',
      priority: 'normal',
      ddl: null,
      pinned: false,
      context: [],
    };
    todos = [t, ...todos];
    return clone(t);
  },

  async wp_list_topics() {
    await delay(160);
    return clone(topics);
  },

  async wp_get_person({ wxid }) {
    await delay(140);
    const p = personFocus[wxid];
    if (!p) throw new Error('没有这个人的跨群记录');
    return clone(p);
  },

  async wp_list_persons() {
    await delay(140);
    return clone(persons);
  },

  async wp_list_inspirations() {
    await delay(160);
    return clone(inspirations);
  },

  async wp_archive_inspiration({ id }) {
    await delay(140);
    const item = inspirations.find((i) => i.id === id);
    if (!item) throw new Error('这条灵感已经不在墙上了');
    item.archived = true;
    return clone(item);
  },

  async wp_get_heatmap() {
    await delay(220);
    return clone(heatmap);
  },

  async wp_search({ q }) {
    await delay(120);
    const key = String(q || '').trim().toLowerCase();
    if (!key) return [];
    return clone(
      searchCorpus.filter(
        (h) =>
          h.text.toLowerCase().includes(key) ||
          h.sender.toLowerCase().includes(key) ||
          h.group.toLowerCase().includes(key),
      ),
    );
  },

  async wp_export({ ids = [], format = 'md' }) {
    await delay(200);
    return exportContent(ids, format);
  },

  async wp_generate_report({ period = 'week' }) {
    await delay(260);
    return buildReport(period);
  },

  async wp_get_settings() {
    await delay(120);
    return clone(settings);
  },

  async wp_update_settings({ patch = {} }) {
    await delay(180);
    settings = { ...settings, ...patch };
    if (patch.cost_limit_month != null) {
      status = { ...status, cost_limit_month: settings.cost_limit_month };
    }
    return clone(settings);
  },
};

export const MOCK_COMMAND_NAMES = Object.keys(handlers);

/**
 * mock 侧的命令入口。ipc.js 在检测不到 window.__TAURI__ 时调用它。
 * @param {string} cmd  wp_xxx
 * @param {object} args 命令入参
 */
export async function mockInvoke(cmd, args = {}) {
  const fn = handlers[cmd];
  if (!fn) throw new Error(`未实现的命令：${cmd}`);
  return fn(args);
}

/** 调试用：把托盘灯切到指定状态（模拟异常/补扫），仅 mock 环境可用 */
export function __mockSetTray(tray) {
  status = { ...status, tray };
}
