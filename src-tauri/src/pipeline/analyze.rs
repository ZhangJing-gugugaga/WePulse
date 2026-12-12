//! 批处理编排：预筛 → 最小上下文 → 模型 → 校验 → 合并/提交 → 降级。
//!
//! 降级契约（设计文档 S17）：模型不可用时不丢弃消息，而是
//! 「本地规则生成 `modelConfirmed=false` 的待办 + 消息留在待分析队列」，
//! 恢复后重放并合并（同 `dedupe_hash` 命中原待办）。

use std::collections::HashSet;

use crate::domain::model::{
    Attribution, Bucket, Context, GroupRule, ModelItem, ModelOutput, Origin, OwnerKind, ParsedDue,
    RawMessage, RejectRule, SourceRole, Todo, TodoSource, TodoStatus, Urgency,
};
use crate::domain::{attribution, merge, timeparse, todo_rules};
use crate::error::{AppError, AppResult};
use crate::pipeline::prefilter;
use crate::pipeline::validate::{self, ValidateScope};
use crate::pipeline::{ModelClient, ModelResult};
use crate::store::db::Db;
use crate::store::{message_repo, queue_repo, todo_repo};
use crate::util::{looks_like_dedupe_key, normalize_title, now_utc, truncate_chars};

/// 分析参数。
#[derive(Debug, Clone)]
pub struct AnalyzeSettings {
    pub clock: timeparse::ClockSettings,
    pub earlier_after_days: i64,
    pub remind_lead_minutes: i64,
}

impl Default for AnalyzeSettings {
    fn default() -> Self {
        Self {
            clock: timeparse::ClockSettings::default(),
            earlier_after_days: 7,
            remind_lead_minutes: 30,
        }
    }
}

/// 批量结果。
#[derive(Debug, Clone, Default)]
pub struct AnalyzeOutcome {
    pub created: i64,
    pub merged: i64,
    pub completed: i64,
    pub degraded: bool,
    pub kept: i64,
}

/// 规则的作用范围是否覆盖当前群（`single` 由消息键 / 标题相等自行限定）。
fn rule_scope_matches(reject: &RejectRule, group_id: &str) -> bool {
    match reject.scope.as_str() {
        "group" => reject.group_id.as_deref() == Some(group_id),
        _ => true,
    }
}

/// 归一标题是否命中「忽略此类 / 不是我的任务」规则。
///
/// 规则存的是**归一标题**（`todo.title`），模型标题也按同一口径归一后比较，
/// 不再用原文包含（标题通常不是原文子串，那是「再次读取又冒出来」的根因）。
fn title_is_ignored(action: &str, ignored_titles: &[String]) -> bool {
    if ignored_titles.is_empty() {
        return false;
    }
    let title = normalize_title(&truncate_chars(action.trim(), 120));
    ignored_titles.iter().any(|pattern| *pattern == title)
}

/// 把命中忽略规则的条目从模型输出里剔掉（其余照常提交）。
fn suppress_ignored_titles(mut output: ModelOutput, ignored_titles: &[String]) -> ModelOutput {
    if ignored_titles.is_empty() {
        return output;
    }
    output
        .items
        .retain(|item| !title_is_ignored(&item.action, ignored_titles));
    output
}

/// 分析一个群的一批消息。
pub fn analyze_group(
    db: &Db,
    account_id: &str,
    client: &dyn ModelClient,
    messages: &[RawMessage],
    rule: &GroupRule,
    reject_rules: &[RejectRule],
    settings: &AnalyzeSettings,
) -> AppResult<AnalyzeOutcome> {
    let mut outcome = AnalyzeOutcome::default();
    if messages.is_empty() {
        return Ok(outcome);
    }

    // 1) 本地预筛 + 入队（保留 msg_id 供失败重放）
    let rules = std::slice::from_ref(rule);
    // 规则分三类用（同一根因：规则命中的是「模型标题」，原文里通常没有这几个字）：
    // - not_mine 按**消息去重键**精确命中（新数据），旧数据退化为标题相等；
    // - ignore_kind / not_mine_pattern 按**归一标题**相等命中，原文包含只作兜底；
    // - 其余规则（transfer_out 等）仍按原文包含。
    let mut not_mine_keys: HashSet<String> = HashSet::new();
    let mut ignored_titles: Vec<String> = Vec::new();
    let mut reject_patterns: Vec<String> = Vec::new();
    for reject in reject_rules {
        let Some(pattern) = reject
            .pattern
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        else {
            continue;
        };
        let scope_ok = rule_scope_matches(reject, &rule.group_id);
        match reject.kind.as_str() {
            crate::store::rule_repo::kind::NOT_MINE_MSG if looks_like_dedupe_key(pattern) => {
                not_mine_keys.insert(pattern.to_string());
            }
            crate::store::rule_repo::kind::NOT_MINE_MSG
            | crate::store::rule_repo::kind::NOT_MINE_PATTERN
            | crate::store::rule_repo::kind::IGNORE_KIND => {
                if scope_ok {
                    ignored_titles.push(pattern.to_string());
                    reject_patterns.push(pattern.to_string());
                }
            }
            _ => {
                if scope_ok {
                    reject_patterns.push(pattern.to_string());
                }
            }
        }
    }
    let mut kept: Vec<(i64, RawMessage)> = Vec::new();
    for message in messages {
        let msg_id = match message_repo::id_of_key(db, &message.dedupe_key)? {
            Some(id) => id,
            None => continue, // 还没落库的消息不参与分析
        };
        // 「不是我的任务」：按消息键直接丢弃，点过一次之后这条消息不会再生成待办
        if not_mine_keys.contains(&message.dedupe_key) {
            queue_repo::mark_filtered(db, msg_id, &message.group_id, Some("not_mine"))?;
            continue;
        }
        let verdict = prefilter::judge(message, rules, &reject_patterns);
        match verdict {
            prefilter::Verdict::Keep | prefilter::Verdict::KeepTruncated(_) => {
                queue_repo::enqueue(db, msg_id, &message.group_id, None)?;
                let mut input = message.clone();
                if let prefilter::Verdict::KeepTruncated(limit) = verdict { input.text = truncate_chars(&input.text, limit); }
                kept.push((msg_id, input));
            }
            prefilter::Verdict::Drop(_reason) => {
                queue_repo::mark_filtered(db, msg_id, &message.group_id, None)?;
            }
        }
    }
    outcome.kept = kept.len() as i64;
    if kept.is_empty() {
        return Ok(outcome);
    }

    // 2) 最小上下文
    let (candidate_todos, todo_ids) = candidate_todos(db, account_id, &rule.group_id)?;
    let context = Context {
        group_id: rule.group_id.clone(),
        group_name: messages
            .first()
            .map(|message| message.group_name.clone())
            .unwrap_or_else(|| rule.group_id.clone()),
        my_aliases: rule.my_aliases.clone(),
        messages: kept.iter().map(|(_, message)| message.clone()).collect(),
        candidate_todos,
    };

    // 3) 调模型（失败则本地降级，消息留在队列）
    let result = match client.analyze(&context) {
        Ok(result) => result,
        Err(error) if error.code == crate::error::ErrCode::Cancelled => return Err(error),
        Err(error) => {
            for (msg_id, _) in &kept {
                queue_repo::mark_failed(db, *msg_id, &error.code.as_text())?;
            }
            for (_, message) in &kept {
                let mentioned = rule.my_aliases.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).any(|alias| {
                    message.text.match_indices(&format!("@{alias}")).any(|(start, hit)| {
                        message.text[..start].chars().next_back().map_or(true, |c| !c.is_alphanumeric()) &&
                        message.text[start+hit.len()..].chars().next().map_or(true, |c| !c.is_alphanumeric() && c != '_')
                    })
                });
                if !mentioned { continue; }
                let item = local_item(message, rule);
                if item.due_date.is_none() { continue; }
                // 降级路径同样要尊重「忽略此类 / 不是我的任务」规则
                if title_is_ignored(&item.action, &ignored_titles) {
                    continue;
                }
                commit_item(db, account_id, &item, message, None, settings, &mut outcome, false)?;
            }
            outcome.degraded = true;
            tracing::warn!(
                code = ?error.code,
                "识别失败，已按本地规则降级并保留待分析队列"
            );
            return Ok(outcome);
        }
    };

    // 4) 校验
    let scope = ValidateScope {
        message_keys: kept.iter().map(|(_, message)| message.dedupe_key.clone()).collect::<HashSet<_>>(),
        todo_ids,
    };
    let cleaned = validate::validate(&result.output, &scope)?;
    // 「忽略此类」的兜底：模型标题归一后与规则标题相等 → 不建待办
    let cleaned = suppress_ignored_titles(cleaned, &ignored_titles);

    // 5) 提交
    commit_output(db, account_id, &cleaned, &kept, rule, settings, &mut outcome)?;

    for (msg_id, _) in &kept {
        queue_repo::mark_analyzed(db, *msg_id)?;
    }
    Ok(outcome)
}

/// 候选待办（供模型引用，最多 5 条）。
fn candidate_todos(
    db: &Db,
    account_id: &str,
    group_id: &str,
) -> AppResult<(Vec<(String, String)>, HashSet<String>)> {
    let (items, _) = todo_repo::list(db, Some(Bucket::Mine), false, 20, 0)?;
    let mut list = Vec::new();
    let mut ids = HashSet::new();
    for item in items {
        if item.account_id != account_id {
            continue;
        }
        if item.group_id.as_deref() != Some(group_id) {
            continue;
        }
        ids.insert(item.id.clone());
        list.push((item.id, item.title));
        if list.len() >= 5 {
            break;
        }
    }
    Ok((list, ids))
}

fn commit_output(
    db: &Db,
    account_id: &str,
    output: &ModelOutput,
    kept: &[(i64, RawMessage)],
    rule: &GroupRule,
    settings: &AnalyzeSettings,
    outcome: &mut AnalyzeOutcome,
) -> AppResult<()> {
    let by_key: std::collections::HashMap<String, &RawMessage> = kept
        .iter()
        .map(|(_, message)| (message.dedupe_key.clone(), message))
        .collect();

    for item in &output.items {
        let Some(message) = by_key.get(&item.primary_msg_dedupe_key) else {
            continue;
        };
        let target = item
            .merge_target_todo_id
            .as_deref()
            .filter(|id| todo_repo::get(db, id).ok().flatten().is_some());
        commit_item(db, account_id, item, message, target, settings, outcome, true)?;
    }

    for completion in &output.completions {
        if let Some(todo) = todo_repo::get(db, &completion.todo_id)? {
            if todo.status.is_active() {
                todo_repo::set_status(db, &todo.id, TodoStatus::SuspectDone, Some("model"))?;
                todo_repo::add_source(
                    db,
                    &todo.id,
                    &TodoSource {
                        msg_dedupe_key: completion.evidence_msg_dedupe_key.clone(),
                        role: SourceRole::Completion,
                        quote_text: None,
                        sent_at_utc: None,
                    },
                    message_repo::id_of_key(db, &completion.evidence_msg_dedupe_key)?,
                )?;
                todo_repo::add_event(
                    db,
                    &todo.id,
                    "suspectDone",
                    &serde_json::json!({"confidence": completion.confidence}),
                )?;
                outcome.completed += 1;
            }
        }
    }

    let _ = rule;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn commit_item(
    db: &Db,
    account_id: &str,
    item: &ModelItem,
    message: &RawMessage,
    model_target: Option<&str>,
    settings: &AnalyzeSettings,
    outcome: &mut AnalyzeOutcome,
    model_confirmed: bool,
) -> AppResult<()> {
    let owner_kind = OwnerKind::from_str(&item.owner_kind);
    let title = truncate_chars(item.action.trim(), 120);
    let due = resolve_due(item, message, settings);

    // 合并判定（纯函数 + 查库结果）
    let hash = merge::dedupe_hash(Some(&message.group_id), owner_kind, &title);
    // 识别恢复时标题常被改写，按同一条原话找到本地降级记录，保留用户纠偏。
    let previous = db.with(|conn| {
        use rusqlite::OptionalExtension;
        Ok(conn.query_row("SELECT t.id FROM todo t JOIN todo_source s ON s.todo_id=t.id
            WHERE t.account_id=?1 AND t.group_id=?2 AND s.msg_dedupe_key=?3 AND t.model_confirmed=0
            AND t.origin NOT IN ('manual','rebuilt') LIMIT 1",
            [account_id, &message.group_id, &message.dedupe_key], |row| row.get::<_,String>(0)).optional()?)
    })?;
    if let Some(id) = previous {
        if model_confirmed {
            todo_repo::apply_patch(db, &id, todo_repo::Patch {model_confirmed:Some(true), ..Default::default()})?;
            outcome.merged += 1;
        }
        return Ok(());
    }
    let lookup = merge::MergeLookup {
        model_target_valid: model_target.map(|value| value.to_string()),
        same_hash: todo_repo::find_active_by_hash(db, account_id, &hash)?,
        cross_group: todo_repo::find_cross_group_candidate(
            db,
            account_id,
            &title,
            message.sender_name.as_deref(),
            &message.sent_at_utc,
            30,
        )?,
    };
    let decision = merge::decide(
        &merge::MergeInput {
            group_id: &message.group_id,
            owner_kind,
            title: &title,
            model_target,
            merge_hint: &item.merge_hint,
        },
        &lookup,
    );

    match decision {
        merge::MergeDecision::Create => {
            let todo = build_todo(db, account_id, item, message, owner_kind, &title, due.as_ref(), &hash, model_confirmed, settings)?;
            todo_repo::insert(db, &todo)?;
            todo_repo::add_source(
                db,
                &todo.id,
                &TodoSource {
                    msg_dedupe_key: message.dedupe_key.clone(),
                    role: SourceRole::Primary,
                    quote_text: Some(truncate_chars(&message.text, 120)),
                    sent_at_utc: Some(message.sent_at_utc.clone()),
                },
                message_repo::id_of_key(db, &message.dedupe_key)?,
            )?;
            todo_repo::add_event(
                db,
                &todo.id,
                "created",
                &serde_json::json!({"by": if model_confirmed { "model" } else { "local" }}),
            )?;
            outcome.created += 1;
        }
        merge::MergeDecision::MergeInto { target, role, reschedule } => {
            todo_repo::add_source(
                db,
                &target,
                &TodoSource {
                    msg_dedupe_key: message.dedupe_key.clone(),
                    role,
                    quote_text: Some(truncate_chars(&message.text, 120)),
                    sent_at_utc: Some(message.sent_at_utc.clone()),
                },
                message_repo::id_of_key(db, &message.dedupe_key)?,
            )?;
            if reschedule {
                if let Some(due) = due.as_ref() {
                    apply_due(db, &target, due, settings)?;
                }
            }
            todo_repo::add_event(
                db,
                &target,
                if reschedule { "reschedule" } else { "merged" },
                &serde_json::json!({"msg": message.dedupe_key}),
            )?;
            // 恢复后合并：本地降级条目被模型结果命中时摘掉「待确认」标记（S17）。
            // 只在模型确认的场景升级，降级重放不会把已确认的条目降回去。
            if model_confirmed {
                todo_repo::apply_patch(
                    db,
                    &target,
                    todo_repo::Patch {
                        model_confirmed: Some(true),
                        ..Default::default()
                    },
                )?;
            }
            outcome.merged += 1;
        }
    }
    Ok(())
}

/// 本地时间解析优先于模型（设计文档 3.4/3.7）。
fn resolve_due(item: &ModelItem, message: &RawMessage, settings: &AnalyzeSettings) -> Option<ParsedDue> {
    let base_date = crate::util::local_date_of(&message.sent_at_utc)
        .or_else(|| crate::util::local_date_of(&message.sent_at))
        .unwrap_or_else(|| chrono::Local::now().date_naive());

    let raw = item
        .due_raw
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(&message.text);
    if let Some(parsed) = timeparse::parse(raw, base_date, &settings.clock) {
        return Some(parsed);
    }

    // 模型给了明确的日期/时间但本地表里没有：接受模型的，但 `raw` 保留原词
    let date = item
        .due_date
        .as_deref()
        .and_then(|value| chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d").ok())?;
    let time = item
        .due_time
        .as_deref()
        .and_then(|value| chrono::NaiveTime::parse_from_str(value, "%H:%M").ok());
    Some(ParsedDue {
        date,
        time,
        has_clock: time.is_some(),
        raw: raw.to_string(),
        confidence: (item.due_confidence.unwrap_or(0.5) * 100.0) as u8,
    })
}

#[allow(clippy::too_many_arguments)]
fn build_todo(
    db: &Db,
    account_id: &str,
    item: &ModelItem,
    message: &RawMessage,
    owner_kind: OwnerKind,
    title: &str,
    due: Option<&ParsedDue>,
    hash: &str,
    model_confirmed: bool,
    settings: &AnalyzeSettings,
) -> AppResult<Todo> {
    let now = now_utc();
    let (due_utc, due_local, has_clock) = due_fields(due);
    let origin = attribution_from(&item.attribution, owner_kind);
    let status = if origin == Origin::FollowUp {
        TodoStatus::Open
    } else if item.attribution == "confirm" || owner_kind == OwnerKind::Unknown {
        TodoStatus::ConfirmPending
    } else {
        TodoStatus::Open
    };
    let bucket = todo_rules::derive_bucket(
        origin,
        status,
        owner_kind,
        due_utc.as_deref(),
        &now,
        &now,
        settings.earlier_after_days,
    );
    let sort_key = todo_rules::sort_key(due_utc.as_deref(), has_clock, &now, due.map(|value| value.date));
    let remind_at = todo_rules::remind_at(due_utc.as_deref(), has_clock, settings.remind_lead_minutes);
    let dedupe_hash = if item.merge_hint == "split" {
        merge::split_hash(Some(&message.group_id), owner_kind, title, &item.action)
    } else {
        hash.to_string()
    };

    let _ = db;
    Ok(Todo {
        id: uuid::Uuid::new_v4().to_string(),
        account_id: account_id.to_string(),
        group_id: Some(message.group_id.clone()),
        title: title.to_string(),
        action_text: Some(message.text.clone()),
        origin,
        owner_kind,
        owner_name: item.owner_name.clone(),
        status,
        bucket,
        due_at_utc: due_utc,
        due_at_local: due_local,
        due_has_clock: has_clock,
        due_raw: due.map(|value| value.raw.clone()),
        remind_at_utc: remind_at,
        postpone_until_utc: None,
        urgency: Urgency::from_str(&item.urgency),
        priority: 0,
        must_read: item.must_read,
        model_confirmed,
        confidence: Some(item.confidence),
        merge_key: None,
        dedupe_hash,
        pinned_note: false,
        sort_key,
        created_at: now.clone(),
        updated_at: now.clone(),
        done_at: None,
        done_by: None,
        last_action_at: now,
        archive_before: None,
        merged_into: None,
        closed_reason: None,
        sources: Vec::new(),
    })
}

fn attribution_from(value: &str, owner_kind: OwnerKind) -> Origin {
    match value {
        "myPromise" => Origin::MyPromise,
        "followUp" => Origin::FollowUp,
        "assigned" => Origin::Assigned,
        _ => {
            if owner_kind == OwnerKind::Me {
                Origin::Assigned
            } else {
                Origin::FollowUp
            }
        }
    }
}

fn due_fields(due: Option<&ParsedDue>) -> (Option<String>, Option<String>, bool) {
    let Some(due) = due else {
        return (None, None, false);
    };
    let local = crate::util::compose_local(due.date, due.time);
    let utc = local.as_deref().map(crate::util::to_utc_string);
    (utc, local, due.has_clock)
}

fn apply_due(db: &Db, todo_id: &str, due: &ParsedDue, settings: &AnalyzeSettings) -> AppResult<()> {
    let (due_utc, due_local, has_clock) = due_fields(Some(due));
    let now = now_utc();
    let sort_key = todo_rules::sort_key(due_utc.as_deref(), has_clock, &now, Some(due.date));
    let remind_at = todo_rules::remind_at(due_utc.as_deref(), has_clock, settings.remind_lead_minutes);
    todo_repo::apply_patch(
        db,
        todo_id,
        todo_repo::Patch {
            postpone_until_utc: Some(None),
            due_at_utc: Some(due_utc.as_deref()),
            due_at_local: Some(due_local.as_deref()),
            due_has_clock: Some(has_clock),
            due_raw: Some(Some(due.raw.as_str())),
            remind_at_utc: Some(remind_at.as_deref()),
            sort_key: Some(sort_key),
            ..Default::default()
        },
    )
}

/// 本地规则降级：用原文 + 时间解析 + 归属判定生成待办（`modelConfirmed=false`）。
fn local_item(message: &RawMessage, rule: &GroupRule) -> ModelItem {
    let base_date = crate::util::local_date_of(&message.sent_at_utc)
        .unwrap_or_else(|| chrono::Local::now().date_naive());
    let parsed = timeparse::parse(&message.text, base_date, &timeparse::ClockSettings::default());
    let decision = attribution::decide(&attribution::AttributionInput {
        text: &message.text,
        sender_name: message.sender_name.as_deref(),
        my_aliases: &rule.my_aliases,
        is_pat: message.is_pat,
    });
    let owner_kind = match decision {
        Attribution::Assigned | Attribution::MyPromise => OwnerKind::Me,
        Attribution::FollowUp => OwnerKind::Other,
        Attribution::Confirm => OwnerKind::Unknown,
    };
    ModelItem {
        action: truncate_chars(&message.text, 40),
        owner_kind: owner_kind.as_str().to_string(),
        owner_name: message.sender_name.clone(),
        attribution: match decision {
            Attribution::Assigned => "assigned",
            Attribution::MyPromise => "myPromise",
            Attribution::FollowUp => "followUp",
            Attribution::Confirm => "confirm",
        }
        .to_string(),
        due_raw: parsed.as_ref().map(|value| value.raw.clone()),
        due_date: parsed.as_ref().map(|value| value.date.to_string()),
        due_time: parsed
            .as_ref()
            .and_then(|value| value.time)
            .map(|time| time.format("%H:%M").to_string()),
        due_confidence: parsed.as_ref().map(|value| f64::from(value.confidence) / 100.0),
        urgency: if parsed.is_some() { "normal" } else { "normal" }.to_string(),
        must_read: false,
        primary_msg_dedupe_key: message.dedupe_key.clone(),
        evidence_msg_dedupe_keys: vec![],
        merge_target_todo_id: None,
        merge_hint: "new".to_string(),
        confidence: 0.3,
    }
}

/// 取模型结果里的 `usage`（测试与用量统计用）。
pub fn tokens_of(result: &ModelResult) -> (i64, i64) {
    (result.tokens_in, result.tokens_out)
}

/// 统一错误出口（保持 `AppError` 语义）。
pub fn as_app_error(error: AppError) -> AppError {
    error
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::model::SourceKind;
    use crate::error::ErrCode;
    use crate::pipeline::MockModel;
    use crate::store::db::Db;

    fn message(dedupe_key: &str, text: &str) -> RawMessage {
        RawMessage {
            server_id: Some(dedupe_key.to_string()),
            group_id: "g1".to_string(),
            group_name: "项目群".to_string(),
            sent_at: "2026-12-11T18:00:00+08:00".to_string(),
            sent_at_utc: "2026-12-11T10:00:00Z".to_string(),
            sender_id: None,
            sender_name: Some("张三".to_string()),
            type_code: 1,
            type_full: None,
            is_system: false,
            is_pat: false,
            text: text.to_string(),
            text_decoded: true,
            quote_key: None,
            withdraw_at: None,
            dedupe_key: format!("s:{dedupe_key}"),
            source: SourceKind::Builtin,
            local_key: None,
        }
    }

    fn rule() -> GroupRule {
        GroupRule {
            group_id: "g1".to_string(),
            selected: true,
            paused: false,
            policy: "all".to_string(),
            my_aliases: vec!["小寇".to_string()],
        }
    }

    fn seed(db: &Db, items: &[RawMessage]) {
        message_repo::insert_batch(db, "acc", items).expect("落库");
    }

    #[test]
    fn 模型可用时按模型结果建待办() {
        let db = Db::in_memory().expect("建库");
        let msg = message("1", "小寇，明天上午十点前把周报发群里");
        seed(&db, std::slice::from_ref(&msg));

        let mock = MockModel::new(vec![ModelOutput {
            items: vec![ModelItem {
                action: "交周报".to_string(),
                owner_kind: "me".to_string(),
                owner_name: None,
                attribution: "assigned".to_string(),
                due_raw: Some("明天上午十点前".to_string()),
                due_date: None,
                due_time: None,
                due_confidence: Some(0.9),
                urgency: "normal".to_string(),
                must_read: true,
                primary_msg_dedupe_key: "s:1".to_string(),
                evidence_msg_dedupe_keys: vec![],
                merge_target_todo_id: None,
                merge_hint: "new".to_string(),
                confidence: 0.9,
            }],
            completions: vec![],
            notes: None,
        }]);

        let outcome = analyze_group(
            &db,
            "acc",
            &mock,
            std::slice::from_ref(&msg),
            &rule(),
            &[],
            &AnalyzeSettings::default(),
        )
        .expect("分析");
        assert_eq!(outcome.created, 1);
        assert!(!outcome.degraded);

        let (items, _) = todo_repo::list(&db, Some(Bucket::Mine), false, 10, 0).expect("列表");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "交周报");
        assert!(items[0].model_confirmed);
        assert_eq!(items[0].bucket, Bucket::Mine);
    }

    #[test]
    fn 模型失败时本地降级且消息留在队列() {
        let db = Db::in_memory().expect("建库");
        let msg = message("2", "@小寇 明天上午十点前把口径确认一下");
        seed(&db, std::slice::from_ref(&msg));

        let mock = MockModel::with_failure(ErrCode::ModelTimeout);
        let outcome = analyze_group(
            &db,
            "acc",
            &mock,
            std::slice::from_ref(&msg),
            &rule(),
            &[],
            &AnalyzeSettings::default(),
        )
        .expect("分析");

        assert!(outcome.degraded);
        assert_eq!(outcome.created, 1);
        let (items, _) = todo_repo::list(&db, None, true, 10, 0).expect("列表");
        assert_eq!(items.len(), 1);
        assert!(!items[0].model_confirmed, "降级待办必须是 modelConfirmed=false");
        assert_eq!(queue_repo::pending_count(&db).expect("待分析"), 1);
    }

    #[test]
    fn 重复消息合并进同一待办() {
        let db = Db::in_memory().expect("建库");
        let first = message("3", "小寇，明天上午十点前把周报发群里");
        let second = message("4", "小寇，明天上午十点前把周报发群里");
        seed(&db, &[first.clone(), second.clone()]);

        let item = |key: &str| ModelItem {
            action: "交周报".to_string(),
            owner_kind: "me".to_string(),
            owner_name: None,
            attribution: "assigned".to_string(),
            due_raw: Some("明天上午十点前".to_string()),
            due_date: None,
            due_time: None,
            due_confidence: Some(0.9),
            urgency: "normal".to_string(),
            must_read: false,
            primary_msg_dedupe_key: key.to_string(),
            evidence_msg_dedupe_keys: vec![],
            merge_target_todo_id: None,
            merge_hint: "new".to_string(),
            confidence: 0.9,
        };
        let mock = MockModel::new(vec![
            ModelOutput { items: vec![item("s:3")], completions: vec![], notes: None },
            ModelOutput { items: vec![item("s:4")], completions: vec![], notes: None },
        ]);

        analyze_group(&db, "acc", &mock, std::slice::from_ref(&first), &rule(), &[], &AnalyzeSettings::default())
            .expect("第一次");
        let second_outcome =
            analyze_group(&db, "acc", &mock, std::slice::from_ref(&second), &rule(), &[], &AnalyzeSettings::default())
                .expect("第二次");

        assert_eq!(second_outcome.merged, 1);
        let (items, _) = todo_repo::list(&db, None, true, 10, 0).expect("列表");
        assert_eq!(items.len(), 1, "同一 dedupe_hash 只应有一条待办");
        assert_eq!(items[0].sources.len(), 2, "两条来源都要保留");
    }
}
