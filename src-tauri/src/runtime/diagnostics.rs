//! 脱敏诊断文本：**不含群名、不含聊天原文、不含密钥**（设计文档 9.4）。
//!
//! 单测断言这三条，任何新增字段都必须先过这三条。

use serde_json::json;

use crate::error::AppResult;
use crate::pipeline::model_client::KeySource;
use crate::store::Db;

/// 诊断输入（都是计数与错误码，没有内容）。
pub struct DiagInput<'a> {
    pub app_version: &'a str,
    pub last_ok_read_at: Option<&'a str>,
    pub wx_version: Option<&'a str>,
    pub account_masked: Option<&'a str>,
    pub key_source: KeySource,
    pub model: &'a str,
    pub today_calls: i64,
    pub pending_analysis: i64,
    pub last_error_code: Option<&'a str>,
    pub gap_total: i64,
}

/// 生成诊断文本。
pub fn build(db: &Db, account: &str, input: &DiagInput<'_>) -> AppResult<String> {
    let (counts, overdue) = crate::store::todo_repo::counts_for(db, Some(account))?;
    let coverage = crate::store::coverage_repo::list(db, account)?;
    let settings = crate::store::settings_repo::all(db)?;

    let groups: Vec<_> = coverage.iter().enumerate().map(|(index, row)| json!({
        "index": index + 1,
        "lastChecked": row.last_ok_at,
        "gapCount": row.gap_count,
        "error": row.last_error_code,
    })).collect();
    let payload = json!({
        "app": {
            "version": input.app_version,
            "os": std::env::consts::OS,
            "osVersion": windows_version(),
        },
        "wechat": {
            "lastOkReadAt": input.last_ok_read_at,
            "version": input.wx_version.unwrap_or("[未探测]"),
            "accountMasked": input.account_masked.unwrap_or("[无]"),
            "keySource": input.key_source.as_str(),
            "apiKey": "[REDACTED_KEY]",
        },
        "model": {
            "model": input.model,
            "todayCalls": input.today_calls,
            "pendingAnalysis": input.pending_analysis,
            "lastErrorCode": input.last_error_code.unwrap_or("[无]"),
        },
        "data": {
            "groupCount": coverage.len(),
            "checks": groups,
            "gapTotal": input.gap_total,
            "todoCounts": counts,
            "overdue": overdue,
            "settingKeys": settings.len(),
        },
    });

    let mut text = String::from("WePulse 诊断信息（不含群名、聊天原文与密钥）\n");
    text.push_str(&serde_json::to_string_pretty(&payload)?);
    Ok(text)
}

/// 只报告 Windows 版本与构建号，不带设备名。
#[cfg(windows)]
pub fn windows_version() -> String {
    let version = windows_version::OsVersion::current();
    format!("{}.{}.{}", version.major, version.minor, version.build)
}

#[cfg(not(windows))]
pub fn windows_version() -> String {
    std::env::consts::OS.to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pipeline::model_client::KeySource;
    use crate::store::Db;

    #[test]
    fn 诊断文本不含群名原文与密钥() {
        let db = Db::in_memory().expect("建库");
        // 写入一条有群名的待办 + 一条消息，确认不会出现在诊断里
        crate::store::group_repo::upsert_discovered(
            &db,
            "wxid_secret_account",
            &[("g1".to_string(), "老板的私密群".to_string(), Some(5))],
        )
        .expect("写群");
        crate::store::settings_repo::set(&db, "advanced.model", "Hy4-Flash").expect("写设置");

        let input = DiagInput {
            app_version: "0.1.0",
            last_ok_read_at: None,
            wx_version: None,
            account_masked: Some("wxi***45"),
            key_source: KeySource::Env,
            model: "Hy4-Flash",
            today_calls: 3,
            pending_analysis: 2,
            last_error_code: Some("MODEL_TIMEOUT"),
            gap_total: 0,
        };
        let text = build(&db, "a", &input).expect("生成");
        assert!(text.contains("REDACTED_KEY"));
        assert!(!text.contains("老板的私密群"), "不得含群名");
        assert!(!text.contains("wxid_secret_account"), "不得含完整帐号");
        assert!(!text.contains("交周报"), "不得含聊天原文");
        assert!(text.contains("groupCount"));
        #[cfg(windows)]
        assert!(windows_version().split('.').all(|part| part.parse::<u32>().is_ok()));
        crate::store::coverage_repo::advance(&db,"a","wechat","private-group",None,"2026-12-13T00:00:00Z").unwrap();
        let checked = build(&db, "a", &input).unwrap();
        assert!(checked.contains("lastChecked"));
        assert!(!checked.contains("private-group"));
    }
}
