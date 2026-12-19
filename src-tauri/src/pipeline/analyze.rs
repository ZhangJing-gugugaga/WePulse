//! 批处理编排：预筛 → 最小上下文 → 模型 → 校验 → 合并/提交 → 降级。
//!
//! 降级契约（设计文档 S17）：模型不可用时不丢弃消息，而是
//! 「本地规则生成 `modelConfirmed=false` 的待办 + 消息留在待分析队列」，
//! 恢复后重放并合并（同 `dedupe_hash` 命中原待办）。

use std::collections::HashSet;

use crate::domain::model::{
    Attribution, Context, GroupRule, ModelItem, ModelOutput, Origin, OwnerKind, ParsedDue,
    RawMessage, RejectRule, SourceRole, Todo, TodoSource, TodoStatus, Urgency,
};
use crate::domain::{attribution, merge, timeparse, todo_rules};
use crate::error::{AppError, AppResult};
use crate::pipeline::prefilter;
use crate::pipeline::validate::{self, ValidateScope};
use crate::pipeline::{ModelClient, ModelResult};
use crate::store::db::{Db, QueryDb};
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
    pub failure: Option<crate::error::ErrCode>,
    pub failed_range: Option<(String, String)>,
    pub kept: i64,
}

/// 规则的作用范围是否覆盖当前群（`single` 由消息键 / 标题相等自行限定）。
fn rule_scope_matches(reject: &RejectRule, group_id: &str) -> bool {
    match reject.scope.as_str() {
        "group" | "single" => reject.group_id.as_deref().map_or(true, |id| id == group_id),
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
    let commit = prepare(
        db,
        account_id,
        client,
        messages,
        rule,
        reject_rules,
        settings,
        &mut Default::default(),
        0,
        usize::MAX,
    )?
    .execute()?;
    commit()
}

type Commit<'a> = Box<dyn FnOnce() -> AppResult<AnalyzeOutcome> + Send + 'a>;
pub(crate) struct Work<'a>(Box<dyn FnOnce() -> AppResult<Commit<'a>> + Send + 'a>);
impl<'a> Work<'a> {
    pub fn execute(self) -> AppResult<Commit<'a>> {
        (self.0)()
    }
}
fn empty<'a>() -> Work<'a> {
    Work(Box::new(|| Ok(Box::new(|| Ok(AnalyzeOutcome::default())))))
}

fn is_self(account: &str, id: &str, aliases: &[String]) -> bool {
    !id.trim().is_empty()
        && (id == account
            || id == crate::datasource::wechat::extract::SELF_MARKER
            || aliases.iter().any(|a| a.trim() == id)
            || account.rsplit_once('_').is_some_and(|(base, suffix)| {
                base == id && suffix.len() == 4 && suffix.bytes().all(|b| b.is_ascii_alphanumeric())
            }))
}

pub(crate) fn prepare<'a>(
    db: &'a Db,
    account_id: &'a str,
    client: &'a dyn ModelClient,
    messages: &[RawMessage],
    rule: &'a GroupRule,
    reject_rules: &[RejectRule],
    settings: &'a AnalyzeSettings,
    people: &mut std::collections::HashMap<String, String>,
    retries: u32,
    char_limit: usize,
) -> AppResult<Work<'a>> {
    let mut outcome = AnalyzeOutcome::default();
    if messages.is_empty() {
        return Ok(empty());
    }

    // 1) 本地预筛 + 入队（保留 msg_id 供失败重放）
    let rules = std::slice::from_ref(rule);
    // 规则分三类用（同一根因：规则命中的是「模型标题」，原文里通常没有这几个字）：
    // - not_mine 按**消息去重键**精确命中（新数据），旧数据退化为标题相等；
    // - ignore_kind / not_mine_pattern 按**归一标题**相等命中，原文包含只作兜底；
    // - 其余规则（transfer_out 等）仍按原文包含。
    let mut not_mine_keys: HashSet<String> = HashSet::new();
    let mut rejected_actions = HashSet::new();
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
                if !scope_ok { continue; }
                let titles = db.with(|conn| {
                    let mut stmt = conn.prepare("SELECT t.title FROM todo t JOIN todo_source s ON t.id=s.todo_id
                        WHERE t.account_id=?1 AND t.group_id=?2 AND t.status='rejected' AND s.msg_dedupe_key=?3")?;
                    let rows = stmt.query_map([account_id,&rule.group_id,pattern], |row| row.get::<_,String>(0))?;
                    Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
                })?;
                if titles.is_empty() {
                    not_mine_keys.insert(pattern.to_string());
                }
                for t in titles { rejected_actions.insert((pattern.to_string(), normalize_title(&t))); }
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
        if message.group_id != rule.group_id { continue; }
        let msg_id = match message_repo::id_in_scope(db, account_id, &message.group_id, message.source.as_str(), &message.dedupe_key)? {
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
                kept.push((msg_id, message.clone()));
            }
            prefilter::Verdict::Drop(_reason) => {
                queue_repo::mark_filtered(db, msg_id, &message.group_id, None)?;
            }
        }
    }
    outcome.kept = kept.len() as i64;
    if kept.is_empty() {
        return Ok(empty());
    }

    // 2) 最小上下文
    let (candidate_todos, todo_ids) = candidate_todos(db, account_id, &rule.group_id)?;
    let mut references = Vec::new();
    if client.allow_references() {
        let mut keys: HashSet<String> = kept.iter().map(|(_,m)|m.dedupe_key.clone()).collect();
        for (index, (_, message)) in kept.iter().enumerate() {
            if references.len() >= 3 { break; }
            if let Some(key) = &message.quote_key {
                if keys.contains(key) { continue; }
            } else if index != 0 || !["这","那","它","他","她","改到","延到","提前","不用了","发了","办好"]
                .iter().any(|word|message.text.contains(word)) { continue; }
            if let Some(previous) = message_repo::reference_for(db, account_id, message)? {
                if keys.insert(previous.dedupe_key.clone())
                    && !not_mine_keys.contains(&previous.dedupe_key)
                    && !rejected_actions.iter().any(|(key, _)| key == &previous.dedupe_key)
                    && !matches!(prefilter::judge(&previous, rules, &reject_patterns), prefilter::Verdict::Drop(_)) {
                    references.push(previous);
                }
            }
        }
    }
    let mut context = Context {
        references,
        group_id: rule.group_id.clone(),
        group_name: kept
            .first()
            .map(|(_,message)| message.group_name.clone())
            .unwrap_or_else(|| rule.group_id.clone()),
        my_aliases: rule.my_aliases.clone(),
        messages: kept.iter().map(|(_, message)| {
            let mut input = message.clone();
            input.text = prefilter::bounded_text(&message.text, &rule.my_aliases);
            input
        }).collect(),
        candidate_todos,
    };

    // 只把本批可区分的发言者序号交给识别服务。昵称相同不能证明本人。

    for message in context.messages.iter_mut().chain(context.references.iter_mut()) {
        let next = people.len() + 1;
        message.sender_id = message.sender_id.take().filter(|id| !id.trim().is_empty()).map(|id| {
            if is_self(account_id, &id, &rule.my_aliases) {
                "self".to_string()
            } else {
                people.entry(id).or_insert_with(|| format!("member{next}")).clone()
            }
        });
    }
    let mut scope = ValidateScope {
        message_keys: kept.iter().map(|(_, message)| message.dedupe_key.clone()).collect::<HashSet<_>>(),
        todo_ids,
    };
    while super::context::render_user_payload(&context).chars().count() > char_limit {
        if context.references.pop().is_some() || context.candidate_todos.pop().is_some() {
            continue;
        }
        let Some(longest) = context.messages.iter_mut().max_by_key(|m| m.text.len()) else {
            break;
        };
        let n = longest.text.chars().count();
        if n <= 1 {
            return Err(AppError::new(crate::error::ErrCode::InvalidArg).detail("批次字符预算不足"));
        }
        longest.text = longest.text.chars().take(n / 2).collect();
    }
    scope
        .todo_ids
        .retain(|id| context.candidate_todos.iter().any(|(key, _)| key == id));
    let batch_id = uuid::Uuid::new_v4().to_string();
    let ids: Vec<_> = kept.iter().map(|(id, _)| *id).collect();
    Ok(Work(Box::new(move || {
        let mut attempt = 0;
        let result = loop {
            let response = client.analyze(&context);
            let (input, output) = response.as_ref().map(tokens_of).unwrap_or_default();
            let result = response.and_then(|reply| validate::validate(&reply.output, &scope));
            let error = result.as_ref().err().map(|e| e.code.as_text());
            queue_repo::record_batch(
                db,
                &batch_id,
                &rule.group_id,
                &batch_id,
                &ids,
                if result.is_ok() { "ok" } else { "failed" },
                &client.model_name(),
                error.as_deref(),
                input,
                output,
            )?;
            if let Err(e) = &result {
                if let Some(delay) = super::model_client::retry_delay(e, attempt, retries) {
                    std::thread::sleep(delay);
                    attempt += 1;
                    continue;
                }
            }
            break result;
        };
        Ok(Box::new(move || {
            // 网络调用期间不持有数据库锁。提交时复查权限，在同一事务中写入任务、依据和队列。
            db.transaction(|tx| {
                client.check_commit(tx, &context, result.is_ok())?;
                for (id, message) in &kept {
                    if message_repo::id_in_scope(
                        tx,
                        account_id,
                        &message.group_id,
                        message.source.as_str(),
                        &message.dedupe_key,
                    )? != Some(*id)
                    {
                        return Err(AppError::new(crate::error::ErrCode::Cancelled));
                    }
                }
                let cleaned = match result {
                    Ok(output) => output,
                    Err(error) if error.code == crate::error::ErrCode::Cancelled => return Err(error),
                    Err(error) => {
                        for (msg_id, _) in &kept {
                            queue_repo::mark_failed(tx, *msg_id, &error.code.as_text())?;
                        }
                        for (_, message) in &kept {
                            let mine = message
                                .sender_id
                                .as_deref()
                                .is_some_and(|id| is_self(account_id, id, &rule.my_aliases));
                            let direct = prefilter::private_task(message, mine);
                            let Some(start) =
                                prefilter::mention_start(&message.text, &rule.my_aliases).or(direct.then_some(0))
                            else {
                                continue;
                            };
                            if rejected_actions.iter().any(|(key, _)| key == &message.dedupe_key) {
                                continue;
                            }
                            if [
                                "撤回",
                                "取消",
                                "不用",
                                "已完成",
                                "已经发",
                                "转述",
                                "转发",
                                "他说",
                                "她说",
                            ]
                            .iter()
                            .any(|phrase| message.text.contains(phrase))
                            {
                                continue;
                            }
                            // 降级时只从点名所在的完整句子取时间，不跨段借用他人的期限。
                            let boundaries = ['。', '！', '？', '；', ';', '\r', '\n'];
                            let before = message.text[..start].rsplit(boundaries).next().unwrap_or("");
                            let after = message.text[start..].split(boundaries).next().unwrap_or("");
                            let sentence = &message.text[start - before.len()..start + after.len()];
                            if (!direct && sentence.matches('@').count() != 1) || sentence.chars().count() > 240 {
                                continue;
                            }
                            let item = local_item(message, sentence.trim(), rule, settings, direct, mine);
                            if !direct && item.due_date.is_none() {
                                continue;
                            }
                            // 降级路径同样要尊重「忽略此类 / 不是我的任务」规则
                            if title_is_ignored(&item.action, &ignored_titles) {
                                continue;
                            }
                            commit_item(tx, account_id, &item, message, None, settings, &mut outcome, false)?;
                        }
                        outcome.degraded = true;
                        outcome.failure = Some(error.code);
                        let times = kept.iter().map(|(_, m)| &m.sent_at_utc);
                        outcome.failed_range = times.clone().min().cloned().zip(times.max().cloned());
                        tracing::warn!(
                            code = ?error.code,
                            "识别失败，已按本地规则降级并保留待分析队列"
                        );
                        return Ok(outcome);
                    }
                };

                let mut cleaned = suppress_ignored_titles(cleaned, &ignored_titles);
                cleaned.items.retain(|item| {
                    !rejected_actions
                        .contains(&(item.primary_msg_dedupe_key.clone(), normalize_title(&item.action)))
                });
                cleaned.items.retain_mut(|item| {
                    if matches!(item.merge_hint.as_str(), "complete" | "transfer_out") {
                        return true;
                    }
                    if item.attribution == "myPromise" {
                        let mine = context
                            .messages
                            .iter()
                            .find(|m| m.dedupe_key == item.primary_msg_dedupe_key)
                            .and_then(|m| m.sender_id.as_deref())
                            == Some("self");
                        if !mine {
                            item.attribution = "confirm".into();
                            item.owner_kind = "unknown".into();
                            item.urgency = "normal".into();
                            item.merge_target_todo_id = None;
                        }
                    }
                    item.owner_kind != "other" || matches!(item.attribution.as_str(), "followUp" | "confirm")
                });
                commit_output(tx, account_id, &cleaned, &kept, rule, settings, &mut outcome)?;
                for (msg_id, _) in &kept {
                    queue_repo::mark_analyzed(tx, *msg_id)?;
                }
                Ok(outcome)
            })
        }))
    })))
}

/// 候选待办（供模型引用，最多 5 条）。
fn candidate_todos(
    db: &Db,
    account_id: &str,
    group_id: &str,
) -> AppResult<(Vec<(String, String)>, HashSet<String>)> {
    db.with(|conn| {
        let mut stmt = conn.prepare(
            "SELECT id, title FROM todo WHERE account_id=?1 AND group_id=?2
             AND status IN ('open','confirmPending','suspectDone','suspectTransferred')
             AND origin!='manual' ORDER BY updated_at DESC, rowid DESC LIMIT 5")?;
        let rows = stmt.query_map([account_id, group_id], |row| Ok((row.get::<_,String>(0)?, row.get::<_,String>(1)?)))?;
        let list = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let ids = list.iter().map(|(id,_)| id.clone()).collect();
        Ok((list, ids))
    })
}

/// 保留用户意图。旧事件只有 by 字段，保守地把三个字段都视为用户改过。
fn manual_changes(db: &impl QueryDb, id: &str) -> AppResult<(bool, bool, bool)> {
    let mut fields = (false,false,false);
    for (kind, _, payload) in todo_repo::events_of(db, id)? {
        if kind == "updated" {
            fields.0 |= payload.get("title").and_then(|v| v.as_bool()).unwrap_or(true);
            fields.1 |= payload.get("due").and_then(|v| v.as_bool()).unwrap_or(true);
            fields.2 |= payload.get("owner").and_then(|v| v.as_bool()).unwrap_or(true);
        }
        if matches!(kind.as_str(), "acceptTransfer" | "rejectTransfer") { fields.2 = true; }
    }
    Ok(fields)
}

fn add_evidence(db: &impl QueryDb, account: &str, id: &str, msg: &RawMessage, role: SourceRole) -> AppResult<()> {
    todo_repo::add_source(db,id,&TodoSource{
        msg_dedupe_key:msg.dedupe_key.clone(),
        role,
        quote_text: Some(truncate_chars(&msg.text,120)),
        sent_at_utc:Some(msg.sent_at_utc.clone())
    },message_repo::id_in_scope(db,account,&msg.group_id,msg.source.as_str(),&msg.dedupe_key)?)
}

fn commit_output(
    db: &impl QueryDb,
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
        let target = item.merge_target_todo_id.as_deref();
        if let Some(id) = target {
            let Some(current) = todo_repo::get(db, id)? else { continue; };
            if !current.status.is_active() || current.account_id != account_id
                || current.group_id.as_deref() != Some(&rule.group_id) { continue; }
        }
        if matches!(item.merge_hint.as_str(), "transfer_out" | "complete") {
            let Some(id) = target else { continue; };
            let transfer = item.merge_hint == "transfer_out";
            let status = if transfer { TodoStatus::SuspectTransferred } else { TodoStatus::SuspectDone };
            let role = if transfer { SourceRole::Transfer } else { SourceRole::Completion };
            if prefilter::is_noise(&message.text) { continue; }
            add_evidence(db,account_id,id,message,role)?;
            todo_repo::set_status(db,id,status,Some("model"))?;
            todo_repo::add_event(db,id,status.as_str(),&serde_json::json!({"confidence":item.confidence}))?;
            continue;
        }
        if let Some(id) = commit_item(db, account_id, item, message, target, settings, outcome, true)? {
            for key in &item.evidence_msg_dedupe_keys {
                if let Some(other) = by_key.get(key) {
                    if key != &message.dedupe_key && !todo_repo::sources_of(db,&id)?.iter().any(|s| s.msg_dedupe_key == *key) {
                        add_evidence(db,account_id,&id,other,SourceRole::Primary)?;
                    }
                }
            }
        }
    }

    for completion in &output.completions {
        let Some(message) = by_key.get(&completion.evidence_msg_dedupe_key) else { continue; };
        if prefilter::is_noise(&message.text) { continue; }
        if let Some(todo) = todo_repo::get(db, &completion.todo_id)? {
            if todo.status.is_active() && todo.account_id == account_id && todo.group_id.as_deref() == Some(&rule.group_id) {
                todo_repo::set_status(db, &todo.id, TodoStatus::SuspectDone, Some("model"))?;
                add_evidence(db, account_id, &todo.id, message, SourceRole::Completion)?;
                todo_repo::add_event(db,&todo.id,"suspectDone",&serde_json::json!({"confidence": completion.confidence}))?;
                outcome.completed += 1;
            }
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn commit_item(
    db: &impl QueryDb,
    account_id: &str,
    item: &ModelItem,
    message: &RawMessage,
    model_target: Option<&str>,
    settings: &AnalyzeSettings,
    outcome: &mut AnalyzeOutcome,
    model_confirmed: bool,
) -> AppResult<Option<String>> {
    let owner_kind = OwnerKind::from_str(&item.owner_kind);
    let title = truncate_chars(item.action.trim(), 120);
    let due = resolve_due(item, message, settings);

    // 合并判定（纯函数 + 查库结果）
    let identity = if owner_kind == OwnerKind::Other {
        format!("{title}#{}#{}",item.owner_name.as_deref().unwrap_or(""),message.sender_id.as_deref().unwrap_or(""))
    } else { title.clone() };
    let hash = if item.merge_hint == "split" {
        merge::split_hash(Some(&message.group_id),owner_kind,&identity,&item.action)
    } else {
        merge::dedupe_hash(Some(&message.group_id), owner_kind, &identity)
    };
    // 恢复和断点重试必须匹配同一帐号、群和原话，避免已完成/手改后的事项复活。
    let previous = db.with(|conn| {
        let mut stmt = conn.prepare("SELECT t.id,t.title,t.dedupe_hash,t.model_confirmed,t.origin FROM todo t JOIN todo_source s ON s.todo_id=t.id
            WHERE t.account_id=?1 AND t.group_id=?2 AND s.msg_dedupe_key=?3 AND t.origin!='manual'
            AND s.role IN ('primary','rebuilt') ORDER BY t.model_confirmed DESC,t.rowid")?;
        let mut rows = stmt.query([account_id,&message.group_id,&message.dedupe_key])?;
        while let Some(row) = rows.next()? {
            let confirmed:bool = row.get(3)?;
            let rebuilt = row.get::<_,String>(4)? == "rebuilt";
            if (!confirmed && !rebuilt) || row.get::<_,String>(2)? == hash ||
                normalize_title(&row.get::<_,String>(1)?) == normalize_title(&title) {
                return Ok(Some((row.get::<_,String>(0)?, confirmed || rebuilt)));
            }
        }
        Ok(None)
    })?;
    if let Some((id,confirmed)) = previous {
        let old = todo_repo::require(db,&id)?;
        if !confirmed && model_confirmed && old.status.is_active() {
            let (keep_title, keep_due, keep_owner) = manual_changes(db,&id)?;
            let revised = build_todo(account_id,item,message,owner_kind,&title,due.as_ref(),&hash,true,settings)?;
            // 重新计算归属、期限和提醒，保留人工设置的标题、推迟及置顶。
            db.with(|conn| {
                conn.execute(
                    "UPDATE todo SET model_confirmed=1,confidence=?2,urgency=?3,must_read=?4,
                    title=CASE WHEN ?5 THEN title ELSE ?6 END,
                    origin=CASE WHEN ?7 THEN origin ELSE ?8 END,
                    owner_kind=CASE WHEN ?7 THEN owner_kind ELSE ?9 END,
                    owner_name=CASE WHEN ?7 THEN owner_name ELSE ?10 END,
                    status=CASE WHEN ?7 THEN status ELSE ?11 END,
                    bucket=CASE WHEN ?7 THEN bucket ELSE ?12 END,
                    due_at_utc=CASE WHEN ?13 THEN due_at_utc ELSE ?14 END,
                    due_at_local=CASE WHEN ?13 THEN due_at_local ELSE ?15 END,
                    due_raw=CASE WHEN ?13 THEN due_raw ELSE ?16 END,
                    due_has_clock=CASE WHEN ?13 THEN due_has_clock ELSE ?17 END,
                    remind_at_utc=CASE WHEN ?13 THEN remind_at_utc ELSE ?18 END,
                    sort_key=CASE WHEN ?13 OR sort_key<0 THEN sort_key ELSE ?19 END,
                    merge_key=?20, updated_at=?21 WHERE id=?1",
                    rusqlite::params![id,item.confidence,revised.urgency.as_str(),item.must_read,
                        keep_title,title,keep_owner,revised.origin.as_str(),owner_kind.as_str(),item.owner_name,
                        revised.status.as_str(),revised.bucket.as_str(),keep_due,revised.due_at_utc,revised.due_at_local,
                        revised.due_raw,revised.due_has_clock,revised.remind_at_utc,revised.sort_key,hash,now_utc()])?;
                Ok(())
            })?;
            todo_repo::add_event(db,&id,"modelRecovered",&serde_json::json!({}))?;
            outcome.merged += 1;
        }
        return Ok(Some(id));
    }
    let lookup = merge::MergeLookup {
        model_target_valid: model_target.map(str::to_string),
        same_hash: todo_repo::find_active_by_hash(db, account_id, &hash)?,
        cross_group: todo_repo::find_cross_group_candidate(db,account_id,message,owner_kind,item.owner_name.as_deref(),&title)?,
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
            let todo = build_todo(account_id, item, message, owner_kind, &title, due.as_ref(), &hash, model_confirmed, settings)?;
            todo_repo::insert(db, &todo)?;
            add_evidence(db,account_id,&todo.id,message,SourceRole::Primary)?;
            todo_repo::add_event(
                db,
                &todo.id,
                "created",
                &serde_json::json!({"by": if model_confirmed { "model" } else { "local" }}),
            )?;
            if message_repo::silent_import(db, account_id, &message.dedupe_key)? {
                todo_repo::add_event(db, &todo.id, "silentImport", &serde_json::json!({}))?;
            }
            outcome.created += 1;
            Ok(Some(todo.id))
        }
        merge::MergeDecision::MergeInto { target, role, reschedule } => {
            let current = todo_repo::require(db,&target)?;
            let stale = current.sources.iter().filter_map(|source| source.sent_at_utc.as_ref())
                .any(|sent| sent > &message.sent_at_utc);
            add_evidence(db,account_id,&target,message,role)?;
            let reschedule = reschedule && !stale && !manual_changes(db,&target)?.1;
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
            outcome.merged += 1;
            Ok(Some(target))
        }
    }
}

/// 本地时间解析优先于模型（设计文档 3.4/3.7）。
fn resolve_due(item: &ModelItem, message: &RawMessage, settings: &AnalyzeSettings) -> Option<ParsedDue> {
    let base_date = crate::util::local_date_of(&message.sent_at_utc)
        .or_else(|| crate::util::local_date_of(&message.sent_at))
        .unwrap_or_else(|| chrono::Local::now().date_naive());

    // 同一条消息可能分派多件事。没有本项时间原词时不能把整段当作期限。
    let raw = item.due_raw.as_deref().map(str::trim).filter(|value| !value.is_empty())?;
    if let Some(mut parsed) = timeparse::parse(raw, base_date, &settings.clock) {
        // 模型给出的是时段原词时不把默认钟点包装成精确截止。
        if ["今晚","明早","明晚","今早","明天早上","下午","晚上","早上","上午","傍晚"]
            .iter().any(|term| raw.contains(term))
            && !raw.contains(['点','时',':','：']) && !raw.contains("班前") {
            parsed.time = None;
            parsed.has_clock = false;
        }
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
    let status = if item.attribution == "confirm" || owner_kind == OwnerKind::Unknown
        || (due.is_none() && item.due_raw.as_deref().is_some_and(|raw| !raw.trim().is_empty())) {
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
    let dedupe_hash = hash.to_string();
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
        due_raw: due.map(|value| value.raw.clone()).or_else(|| item.due_raw.clone()),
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

fn apply_due(db: &impl QueryDb, todo_id: &str, due: &ParsedDue, settings: &AnalyzeSettings) -> AppResult<()> {
    let (due_utc, due_local, has_clock) = due_fields(Some(due));
    let now = now_utc();
    let sort_key = todo_rules::sort_key(due_utc.as_deref(), has_clock, &now, Some(due.date));
    let remind_at = todo_rules::remind_at(due_utc.as_deref(), has_clock, settings.remind_lead_minutes);
    todo_repo::apply_patch(
        db,
        todo_id,
        todo_repo::Patch {
            touch_action: false,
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
fn local_item(
    message: &RawMessage,
    sentence: &str,
    rule: &GroupRule,
    settings: &AnalyzeSettings,
    direct: bool,
    mine: bool,
) -> ModelItem {
    let base_date =
        crate::util::local_date_of(&message.sent_at_utc).unwrap_or_else(|| chrono::Local::now().date_naive());
    let parsed = timeparse::parse(sentence, base_date, &settings.clock);
    let decision = attribution::decide(&attribution::AttributionInput {
        text: sentence,
        sender_name: message.sender_name.as_deref(),
        my_aliases: &rule.my_aliases,
        is_pat: message.is_pat,
    });
    // 本地兜底没有可验证的本人发送者标识，不能把他人说的“我”当作本人。
    let decision = if direct {
        if mine {
            Attribution::MyPromise
        } else {
            Attribution::Assigned
        }
    } else if matches!(decision, Attribution::MyPromise)
        || ["我明天", "我今晚", "我今天", "我会", "我负责"]
            .iter()
            .any(|term| sentence.contains(term))
    {
        Attribution::Confirm
    } else { decision };
    let owner_kind = match decision {
        Attribution::Assigned | Attribution::MyPromise => OwnerKind::Me,
        Attribution::FollowUp => OwnerKind::Other,
        Attribution::Confirm => OwnerKind::Unknown,
    };
    ModelItem {
        action: truncate_chars(sentence, 40),
        owner_kind: owner_kind.as_str().to_string(),
        owner_name: None,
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
        urgency: "normal".to_string(),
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
    use crate::domain::model::{Bucket, SourceKind};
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

    #[test]
    fn count_and_char_budget() {
        let batch = vec![message("1", &"文".repeat(1000)); 5];
        assert_eq!(
            crate::runtime::read_service::chunk_sizes(&batch, &rule(), 2, 12000),
            vec![2, 2, 1]
        );
        assert_eq!(
            crate::runtime::read_service::chunk_sizes(&batch, &rule(), 40, 1800),
            vec![1; 5]
        );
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
