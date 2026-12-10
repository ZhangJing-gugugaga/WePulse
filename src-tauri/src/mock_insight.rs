//! 洞察类 mock 数据：人物焦点 / 灵感墙 / 热力图 / 跨群搜索语料。
//! 与 mock_data.rs（状态/待办/话题/报告/设置）按数据域拆分，控制单文件规模。
//!
//! 演进路径：接真实 chatlog 只读底座后，本文件各函数替换为本地解密库只读查询 + AI 提炼结果。

use crate::mock_data::days_ago;
use crate::models::*;
use chrono::{Datelike, Duration, Local};

// ---------- 人物焦点（wxid 统一主键，PRD 2.4） ----------

pub fn seed_persons() -> Vec<Person> {
    vec![
        Person {
            wxid: "wxid_chenhaoran".into(),
            name: "陈浩然(项目经理)".into(),
            groups: vec!["智造云-项目联调群".into(), "智造云-研发日常群".into()],
            mentions: 47,
        },
        Person {
            wxid: "wxid_wangjianguo".into(),
            name: "王建国(供应链总监)".into(),
            groups: vec!["供应链优化专项群".into(), "智造云-研发日常群".into()],
            mentions: 39,
        },
        Person {
            wxid: "wxid_linxiaoyun".into(),
            name: "林晓芸(销售)".into(),
            groups: vec!["华宇客户对接群".into()],
            mentions: 26,
        },
        Person {
            wxid: "wxid_zhaoyiming".into(),
            name: "赵一鸣(后端)".into(),
            groups: vec!["智造云-研发日常群".into(), "智造云-项目联调群".into()],
            mentions: 21,
        },
    ]
}

/// TODO(chatlog): 接入真实底座后，本函数按 wxid 聚合查询多群发言并交给 AI 提炼「反复强调内容」
pub fn person_focus(wxid: &str) -> Option<PersonFocus> {
    let (name, repeated, todos) = match wxid {
        "wxid_chenhaoran" => (
            "陈浩然(项目经理)",
            vec![
                PersonRepeatedItem { text: "周五客户要验收，回归必须先跑".into(), group: "智造云-项目联调群".into(), count: 6 },
                PersonRepeatedItem { text: "报告要有截图佐证，不要只给结论".into(), group: "智造云-项目联调群".into(), count: 3 },
                PersonRepeatedItem { text: "数据量过万后的导出性能要关注".into(), group: "智造云-研发日常群".into(), count: 2 },
            ],
            vec!["周五前提交联调环境回归报告（DDL 周五 18:00）".into()],
        ),
        "wxid_wangjianguo" => (
            "王建国(供应链总监)",
            vec![
                PersonRepeatedItem { text: "排期调整明早给准信".into(), group: "供应链优化专项群".into(), count: 2 },
                PersonRepeatedItem { text: "供应商 B 的延期必须留书面记录".into(), group: "供应链优化专项群".into(), count: 4 },
            ],
            vec!["季度供应商评审会材料准备（月底 DDL）".into(), "等待排期确认，明早跟进".into()],
        ),
        "wxid_linxiaoyun" => (
            "林晓芸(销售)",
            vec![
                PersonRepeatedItem { text: "修订版报价单中午前发我".into(), group: "华宇客户对接群".into(), count: 3 },
                PersonRepeatedItem { text: "客户对 A 型号单价有异议，先别口头承诺".into(), group: "华宇客户对接群".into(), count: 2 },
            ],
            vec!["把报价单修订版发给华宇采购（明日 12:00）".into()],
        ),
        "wxid_zhaoyiming" => (
            "赵一鸣(后端)",
            vec![
                PersonRepeatedItem { text: "导出接口必须压测，不能裸上".into(), group: "智造云-研发日常群".into(), count: 5 },
            ],
            vec![],
        ),
        _ => return None,
    };
    Some(PersonFocus { wxid: wxid.into(), name: name.into(), repeated, todos })
}

// ---------- 灵感墙 ----------

/// TODO(jina): 接入真实底座后，url 正文经 Jina Reader 抓取为 Markdown，AI 总结 insight 与打分
pub fn seed_inspirations() -> Vec<Inspiration> {
    vec![
        Inspiration {
            id: "insp-001".into(),
            title: "从 0 到 1 搭建本地优先的个人知识管理系统".into(),
            platform: Platform::WeChatOfficial,
            url: "https://mp.weixin.qq.com/s/example-knowledge-base".into(),
            score: 9,
            recommend_by: "赵一鸣(后端)".into(),
            recommend_quote: "这篇和我最近折腾 Obsidian 的思路完全一致，本地 Markdown 目录树天然兼容".into(),
            insight: "灵感归档不必依赖云端笔记：层级目录 + 文件名规范本身就是可检索结构，WePulse 的知识库归档可以直接照此设计。".into(),
            topic_dir: "知识管理/方法论".into(),
            archived: false,
        },
        Inspiration {
            id: "insp-002".into(),
            title: "Rust 桌面应用内存占用实测：Tauri vs Electron".into(),
            platform: Platform::Bilibili,
            url: "https://www.bilibili.com/video/BVexample-tauri".into(),
            score: 8,
            recommend_by: "陈浩然(项目经理)".into(),
            recommend_quote: "我们天天吐槽微信吃内存，自己做工具别重蹈覆辙".into(),
            insight: "Tauri 空载内存约为 Electron 的 1/4，印证了 PRD 选型判断；常驻托盘工具的形态收益主要来自系统 WebView 复用。".into(),
            topic_dir: "技术选型/桌面端".into(),
            archived: false,
        },
        Inspiration {
            id: "insp-003".into(),
            title: "工信部发布工业软件数据接口新规征求意见稿".into(),
            platform: Platform::News,
            url: "https://example-news.com/miit-industrial-software".into(),
            score: 7,
            recommend_by: "王建国(供应链总监)".into(),
            recommend_quote: "这个要盯着，可能影响我们客户侧的数据合规要求".into(),
            insight: "若最终稿要求供应商系统开放标准只读接口，与 WePulse「本地只读采集」路线天然契合，反而是机会。".into(),
            topic_dir: "行业情报/政策法规".into(),
            archived: false,
        },
        Inspiration {
            id: "insp-004".into(),
            title: "2025 企业协作 SaaS 竞品格局季度研报摘要".into(),
            platform: Platform::ResearchReport,
            url: "https://example-report.com/saas-2025q4".into(),
            score: 6,
            recommend_by: "林晓芸(销售)".into(),
            recommend_quote: "第 3 页那张竞争矩阵图可以截给客户看".into(),
            insight: "竞品在「跨群检索」这个切点上普遍薄弱，个人助理型工具的差异化叙事有据可依。".into(),
            topic_dir: "行业情报/竞品动态".into(),
            archived: false,
        },
        Inspiration {
            id: "insp-005".into(),
            title: "SQLite FTS5 中文分词实践与踩坑".into(),
            platform: Platform::WeChatOfficial,
            url: "https://mp.weixin.qq.com/s/example-fts5".into(),
            score: 8,
            recommend_by: "赵一鸣(后端)".into(),
            recommend_quote: "微信聊天记录全文搜索的关键就是它，正好我们要做跨群秒搜".into(),
            insight: "FTS5 配 jieba 分词可达毫秒级检索，是 wp_search 接真实底座后的首选实现路径。".into(),
            topic_dir: "技术选型/搜索引擎".into(),
            archived: false,
        },
    ]
}

// ---------- 热力图（日历 x 小时矩阵） ----------

/// 程序化生成最近 14 天 x 白名单 4 个群 x 9-21 点的热力矩阵（周末低峰），
/// 保证"哪天哪个时段群里炸锅"一眼可读，且避免手写数百条字面量。
pub fn seed_heatmap() -> Vec<HeatCell> {
    let groups = ["智造云-项目联调群", "华宇客户对接群", "供应链优化专项群", "智造云-研发日常群"];
    let mut cells = Vec::new();
    for d in 0..14 {
        let date = Local::now().date_naive() - Duration::days(d);
        let is_weekend = date.weekday().number_from_monday() >= 6;
        for (gi, group) in groups.iter().enumerate() {
            for hour in 9..=21 {
                // 伪随机但确定性的密度：工作日午间(11-13)与晚间(17-19)双峰，群序号做相位偏移
                let peak1 = 12i64 - (hour - 12).abs();
                let peak2 = 18i64 - (hour - 18).abs();
                let base = peak1.max(peak2) * (10 + gi * 3);
                let day_factor = (date.day() as i64 * 7 + hour * 3 + gi as i64) % 9;
                let weekend_cut = if is_weekend { 3 } else { 10 };
                let count = (base + day_factor) / weekend_cut;
                if count > 0 {
                    cells.push(HeatCell {
                        date: date.format("%Y-%m-%d").to_string(),
                        hour,
                        group: group.to_string(),
                        count,
                    });
                }
            }
        }
    }
    cells
}

// ---------- 跨群搜索语料（wp_search 在此过滤） ----------

/// TODO(chatlog): 接入真实底座后，改为 SQLite FTS5 索引查询（复用 liaoji 的索引设计），
/// 支持关键词 + 发言人 + 群名 + 日期组合检索
pub fn search_corpus() -> Vec<SearchHit> {
    vec![
        SearchHit { id: "hit-001".into(), group: "智造云-项目联调群".into(), sender: "陈浩然(项目经理)".into(), time: format!("{} 16:42", days_ago(1)), text: "@所有人 周五客户要验收，联调环境必须先跑一轮全量回归，报告发群里".into() },
        SearchHit { id: "hit-002".into(), group: "智造云-项目联调群".into(), sender: "赵一鸣(后端)".into(), time: format!("{} 10:15", days_ago(1)), text: "导出接口在数据量过万后明显变慢，压测方案我周五前给出来".into() },
        SearchHit { id: "hit-003".into(), group: "华宇客户对接群".into(), sender: "林晓芸(销售)".into(), time: format!("{} 09:12", days_ago(0)), text: "@阿岚 客户说上一版单价有出入，修订版报价单今天中午前发我一份".into() },
        SearchHit { id: "hit-004".into(), group: "华宇客户对接群".into(), sender: "华宇-采购部-周经理".into(), time: format!("{} 09:30", days_ago(0)), text: "A 型号 3.2 和 3.5 哪个是执行价？合同附件里没写自动恢复条款".into() },
        SearchHit { id: "hit-005".into(), group: "供应链优化专项群".into(), sender: "王建国(供应链总监)".into(), time: format!("{} 14:30", days_ago(3)), text: "月底开季度供应商评审会，各家交付数据需要统一汇总成表格".into() },
        SearchHit { id: "hit-006".into(), group: "供应链优化专项群".into(), sender: "王建国(供应链总监)".into(), time: format!("{} 11:02", days_ago(2)), text: "供应商 B 延期一周签收，按合同 12.4 条应当书面留痕并主张扣款".into() },
        SearchHit { id: "hit-007".into(), group: "智造云-研发日常群".into(), sender: "赵一鸣(后端)".into(), time: format!("{} 11:20", days_ago(1)), text: "V2.3 发版清单补上了，灰度开关也在里面，阿岚你之前提的那条包含在内".into() },
        SearchHit { id: "hit-008".into(), group: "智造云-研发日常群".into(), sender: "孙倩(测试)".into(), time: format!("{} 15:47", days_ago(2)), text: "回归用例已评审完，登录模块新增了验证码绕过的异常场景用例".into() },
        SearchHit { id: "hit-009".into(), group: "智造云-项目联调群".into(), sender: "孙倩(测试)".into(), time: format!("{} 17:05", days_ago(1)), text: "今天下午回归发现 3 个缺陷，其中导出超时那个建议降为 P1，有临时绕过方案".into() },
        SearchHit { id: "hit-010".into(), group: "华宇客户对接群".into(), sender: "华宇-信息部-吴工".into(), time: format!("{} 13:20", days_ago(4)), text: "下季度预算里我们考虑加购 20 个并发席位，先让供应商报个价".into() },
    ]
}
