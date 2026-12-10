//! 原型阶段 mock 数据：全部为内置中文假数据，对齐 PRD 用户故事场景。
//!
//! 演进路径（接真实 chatlog 只读底座）：
//! - TODO(chatlog): 每个种子函数将来替换为从 chatlog 本地 API / SQLite 解密库的只读查询；
//! - TODO(chatlog): 采集侧接入 sjzar/chatlog 复用代码后，todos/topics/persons 由
//!   四级智能路由（PRD 2.3）的 AI 判定结果写入，而不是静态种子；
//! - TODO(ai-cost): cost_* 字段改为按月累计真实 token 消耗换算人民币。
//! 原型阶段不发任何网络请求（Jina/AI 只留接口位与注释）。

use crate::models::*;
use chrono::{Duration, Local};

/// 当前 ISO 时间（本地时区），供 last_scan / updated / 消息时间生成
fn now_iso() -> String {
    Local::now().format("%Y-%m-%dT%H:%M:%S+08:00").to_string()
}

/// 最近第 n 天前的日期串 YYYY-MM-DD（pub(crate)：mock_insight.rs 复用）
pub(crate) fn days_ago(n: i64) -> String {
    (Local::now().date_naive() - Duration::days(n)).format("%Y-%m-%d").to_string()
}

// ---------- 系统状态 ----------

pub fn system_status() -> SystemStatus {
    SystemStatus {
        tray: TrayState::Idle,
        wechat_connected: true,
        // 对齐 PRD 心跳示例："今日已巡检 12 个群共 840 条消息"
        scanned_groups: 12,
        scanned_messages: 840,
        last_scan: now_iso(),
        cost_today: 1.6,
        cost_month: 23.5,
        cost_limit_month: 50.0,
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

// ---------- 待办看板 ----------

fn ctx(sender: &str, time: &str, text: &str) -> TodoContextItem {
    TodoContextItem { sender: sender.into(), time: time.into(), text: text.into() }
}

pub fn seed_todos() -> Vec<Todo> {
    vec![
        Todo {
            id: "todo-001".into(),
            title: "周五前提交联调环境回归报告".into(),
            detail: "客户侧验收前需要完整回归：登录/权限/导出三个模块，@我 并给了明确交付物与 DDL，命中必看词「验收」，归为待我处理。".into(),
            status: TodoStatus::PendingMine,
            source_group: "智造云-项目联调群".into(),
            source_sender: "陈浩然(项目经理)".into(),
            priority: Priority::High,
            ddl: Some(format!("{}T18:00:00+08:00", days_ago(-2))),
            pinned: true,
            context: vec![
                ctx("陈浩然(项目经理)", "昨天 16:42", "@所有人 周五客户要验收，联调环境必须先跑一轮全量回归，报告发群里"),
                ctx("陈浩然(项目经理)", "昨天 16:43", "@阿岚 回归这块你来牵头，周五下班前给我报告"),
                ctx("阿岚(我)", "昨天 16:50", "收到，我整理一份回归清单，明天先跑登录和权限"),
            ],
        },
        Todo {
            id: "todo-002".into(),
            title: "把报价单修订版发给华宇采购".into(),
            detail: "销售在群里第三次催了，截图里的表格需要人工复核单价后再发，命中必看词「报价」。".into(),
            status: TodoStatus::PendingMine,
            source_group: "华宇客户对接群".into(),
            source_sender: "林晓芸(销售)".into(),
            priority: Priority::High,
            ddl: Some(format!("{}T12:00:00+08:00", days_ago(-1))),
            pinned: false,
            context: vec![
                ctx("林晓芸(销售)", "09:12", "@阿岚 客户说上一版单价有出入，修订版今天中午前发我一份，我转给采购"),
                ctx("林晓芸(销售)", "09:13", "[图片] 这是采购标注过的对比表"),
            ],
        },
        Todo {
            id: "todo-003".into(),
            title: "等待王总确认新季度排期，明早跟进一次".into(),
            detail: "属于「需跟进」档：他人承诺事项（王总说今天给结果），次日无回复则需要拉一次语音对齐。".into(),
            status: TodoStatus::NeedFollowUp,
            source_group: "供应链优化专项群".into(),
            source_sender: "王建国(供应链总监)".into(),
            priority: Priority::Normal,
            ddl: None,
            pinned: false,
            context: vec![
                ctx("王建国(供应链总监)", "昨天 19:05", "排期调整方案我今晚看一下，明天上午给你们准信"),
            ],
        },
        Todo {
            id: "todo-004".into(),
            title: "确认 V2.3 发版清单里是否含灰度开关".into(),
            detail: "同事在群里口头确认过「包含灰度」，系统检测到关键词命中但未@我，标为疑似完成待确认。".into(),
            status: TodoStatus::SuspectedDone,
            source_group: "智造云-研发日常群".into(),
            source_sender: "赵一鸣(后端)".into(),
            priority: Priority::Normal,
            ddl: None,
            pinned: false,
            context: vec![
                ctx("赵一鸣(后端)", "昨天 11:20", "V2.3 发版清单我补上了，灰度开关也在里面，阿岚你之前提的那条包含在内"),
            ],
        },
        Todo {
            id: "todo-005".into(),
            title: "补充巡检白名单群勾选说明到接入文档".into(),
            detail: "小事随手完成并归档：5 分钟内可完成的文档补充，来自手动新增。".into(),
            status: TodoStatus::Archived,
            source_group: "WePulse 自用".into(),
            source_sender: "手动新增".into(),
            priority: Priority::Low,
            ddl: None,
            pinned: false,
            context: vec![],
        },
        Todo {
            id: "todo-006".into(),
            title: "季度供应商评审会材料准备".into(),
            detail: "大任务：需要汇总三家供应商本季度的交付质量数据，DDL 在月底，当前处于待我处理。".into(),
            status: TodoStatus::PendingMine,
            source_group: "供应链优化专项群".into(),
            source_sender: "王建国(供应链总监)".into(),
            priority: Priority::Normal,
            ddl: Some(format!("{}T18:00:00+08:00", days_ago(-15))),
            pinned: false,
            context: vec![
                ctx("王建国(供应链总监)", "三天前 14:30", "月底开季度供应商评审会，各家交付数据阿岚统一汇总"),
            ],
        },
    ]
}

// ---------- 话题洞察 ----------

pub fn seed_topics() -> Vec<Topic> {
    vec![
        Topic {
            id: "topic-001".into(),
            title: "联调环境回归范围之争：要不要包含性能压测".into(),
            group: "智造云-项目联调群".into(),
            consensus: vec![
                "登录/权限/导出三模块必测，双方无异议".into(),
                "回归报告以 Excel 清单 + 截图佐证为交付形态".into(),
            ],
            disagreements: vec![
                "压测是否纳入本轮：陈浩然认为客户验收不考性能，赵一鸣坚持数据量过万后导出接口必须压".into(),
            ],
            risks: vec![
                "若压测不纳入，上线后首个大客户并发场景无数据兜底".into(),
            ],
            heat: 82,
            updated: now_iso(),
        },
        Topic {
            id: "topic-002".into(),
            title: "华宇采购报价出入：是单价口径还是折扣到期".into(),
            group: "华宇客户对接群".into(),
            consensus: vec!["出入集中在 A 型号单价，双方都对上了 3.2 与 3.5 两个数".into()],
            disagreements: vec!["我方认为是去年阶梯折扣到期恢复原价，客户认为合同未约定自动恢复".into()],
            risks: vec!["口径不拉齐可能影响本季度续约谈判".into()],
            heat: 76,
            updated: now_iso(),
        },
        Topic {
            id: "topic-003".into(),
            title: "供应商 B 交付延期是否触发合同违约条款".into(),
            group: "供应链优化专项群".into(),
            consensus: vec!["延期事实清楚：约定 12 月 5 日，实际 12 月 12 日签收".into()],
            disagreements: vec!["王建国主张按条款扣款，法务倾向先协商保产能".into()],
            risks: vec!["若扣款可能影响明年 B 的产能倾斜分配".into()],
            heat: 64,
            updated: now_iso(),
        },
        Topic {
            id: "topic-004".into(),
            title: "AI 巡检工具的数据安全边界讨论".into(),
            group: "智造云-研发日常群".into(),
            consensus: vec!["聊天数据必须 100% 本地只读，白名单硬隔离，无异议".into()],
            disagreements: vec!["语音转文字走云端还是本地模型，成本与低配办公机算力各执一词".into()],
            risks: vec!["云端方案若未做脱敏，存在截图泄露群内敏感报价的风险".into()],
            heat: 58,
            updated: now_iso(),
        },
    ]
}

// ---------- 人物焦点 / 灵感墙 / 热力图 / 搜索语料 ----------
// 以上四类洞察数据体量较大，按数据域拆分到 mock_insight.rs（人物/灵感/热力/语料）

// ---------- 周报 / 月报 ----------

/// TODO(chatlog): 接入真实底座后，done/conclusions/top_collaborators 由本期待办流转记录与话题聚合结果生成
pub fn build_report(period: ReportPeriod) -> Report {
    let (range, done, conclusions, collaborators) = match period {
        ReportPeriod::Week => (
            format!("{} ~ {}", days_ago(6), days_ago(0)),
            vec![
                "完成联调环境登录/权限模块回归，缺陷均已闭环".into(),
                "V2.3 发版清单确认含灰度开关，随版本发布".into(),
                "供应商 B 延期事件完成书面留痕".into(),
            ],
            vec![
                "智造云联调：回归范围分歧未决（压测是否纳入），周五验收前需拉齐".into(),
                "华宇采购：A 型号单价口径差异源于阶梯折扣到期，法务口径待确认".into(),
                "供应链：季度评审材料已启动汇总，DDL 月底".into(),
            ],
            vec![
                Collaborator { name: "陈浩然(项目经理)".into(), count: 23 },
                Collaborator { name: "王建国(供应链总监)".into(), count: 18 },
                Collaborator { name: "赵一鸣(后端)".into(), count: 14 },
                Collaborator { name: "林晓芸(销售)".into(), count: 11 },
            ],
        ),
        ReportPeriod::Month => (
            format!("{} ~ {}", days_ago(29), days_ago(0)),
            vec![
                "完成客户验收 P0 缺陷清零，验收一次性通过".into(),
                "完成季度供应商评审并输出改进计划".into(),
                "落地白名单群降噪规则，无效提醒量下降约六成".into(),
            ],
            vec![
                "华宇续约谈判进入报价确认阶段，单价口径是唯一未决项".into(),
                "智造云进入稳定迭代期，性能压测常态化被提上日程".into(),
                "供应链优化专项完成 B 供应商整改跟踪".into(),
            ],
            vec![
                Collaborator { name: "王建国(供应链总监)".into(), count: 76 },
                Collaborator { name: "陈浩然(项目经理)".into(), count: 71 },
                Collaborator { name: "华宇-采购部-周经理".into(), count: 45 },
                Collaborator { name: "林晓芸(销售)".into(), count: 38 },
            ],
        ),
    };
    let period_label = match period { ReportPeriod::Week => "周报", ReportPeriod::Month => "月报" };
    let mut md = String::new();
    md.push_str(&format!("# WePulse {}（{}）\n\n", period_label, range));
    md.push_str("## 本期完成\n\n");
    for item in &done { md.push_str(&format!("- {}\n", item)); }
    md.push_str("\n## 核心结论\n\n");
    for item in &conclusions { md.push_str(&format!("- {}\n", item)); }
    md.push_str("\n## 高频协作对象\n\n");
    for c in &collaborators { md.push_str(&format!("- {}: {} 次互动\n", c.name, c.count)); }
    md.push_str("\n> 本报告由 WePulse 基于本地只读聊天记录自动汇总，可直接修改后粘贴进周报。\n");
    Report { period, range, done, conclusions, top_collaborators: collaborators, markdown: md }
}

// ---------- 设置中心默认值（对齐 PRD 2.7 默认列） ----------

pub fn default_settings() -> Settings {
    Settings {
        dock_mode: DockMode::Island,
        opacity: 85,
        screen_shield: true,
        sensitivity: Sensitivity::Balanced,
        scan_start: 9,
        scan_end: 22,
        cost_limit_month: 50.0,
        interest_radar: "帮我盯着群里提到竞品动态、新政策或 AI 新工具的讨论".into(),
        link_score_min: 7,
        keyword_must: vec!["@我".into(), "验收".into(), "报价".into(), "DDL".into()],
        keyword_block: vec!["接龙".into(), "投票".into(), "收到".into()],
    }
}
