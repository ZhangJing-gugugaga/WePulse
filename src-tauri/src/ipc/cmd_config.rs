//! 配置与信息命令：`cfg_get` / `cfg_patch` / `app_info`。

use tauri::State;

use crate::config::{keys, Defaults};
use crate::domain::model::Bucket;
use crate::error::{AppError, AppResult, ErrCode};
use crate::ipc::dto::*;
use crate::state::AppState;
use crate::store::{account_repo, coverage_repo, group_repo, settings_repo, usage_repo};

/// 组装完整设置视图（`cfg_get` 与写后回读共用同一实现，避免两处漂移）。
pub fn build_config_view(state: &AppState) -> AppResult<ConfigView> {
    let db = &state.db;

    let onboard_step = settings_repo::onboard_step(db)?;
    let onboard_done = settings_repo::get_bool_or(db, keys::ONBOARD_DONE, false)?;

    let account = match account_repo::current(db)? {
        Some(row) => Some(AccountView {
            masked_id: account_repo::mask_id(&row.id),
            wx_version: row.wx_version,
            last_ok_read_at: row.last_ok_read_at,
        }),
        None => None,
    };

    let mut groups = Vec::new();
    let account_id = state.account();
    for group in group_repo::list_for(db, &account_id)? {
        let coverage = match coverage_repo::get(db, &account_id, &group.id)? {
            Some(row) => {
                let gaps = coverage_repo::gaps_of(db, &account_id, &group.id)?
                    .into_iter()
                    .map(|(from, to, reason)| CoverageGapView {
                        from: crate::util::to_local_string(&from),
                        to: crate::util::to_local_string(&to),
                        reason,
                    })
                    .collect();
                Some(CoverageView {
                    group_id: row.group_id,
                    group_name: group.name.clone(),
                    source: row.source,
                    covered_from: row.covered_from.map(|value| crate::util::to_local_string(&value)),
                    covered_to: row.covered_to.map(|value| crate::util::to_local_string(&value)),
                    last_ok_at: row.last_ok_at,
                    last_error: row.last_error_code.map(|code| AppError::new(parse_code(&code))),
                    gaps,
                })
            }
            None => None,
        };
        groups.push(GroupView {
            id: group.id,
            name: group.name,
            member_count: group.member_count,
            selected: group.selected,
            paused: group.paused,
            policy: group.policy,
            my_aliases: group.my_aliases,
            coverage,
        });
    }

    let read = ReadSettingsView {
        mode: settings_repo::get_or(db, keys::READ_MODE, Defaults::READ_MODE)?,
        interval_minutes: settings_repo::get_i64_or(db, keys::READ_INTERVAL, Defaults::INTERVAL_MINUTES)?,
        first_days: settings_repo::get_i64_or(db, keys::READ_FIRST_DAYS, Defaults::FIRST_DAYS)?,
    };

    let identity = IdentitySettingsView {
        my_aliases: settings_repo::get_string_list(db, keys::MY_ALIASES)?,
    };

    let reminders = ReminderSettingsView {
        enabled: settings_repo::get_bool_or(db, keys::REMIND_ENABLED, Defaults::REMIND_ENABLED)?,
        lead_minutes: settings_repo::get_i64_or(db, keys::REMIND_LEAD, Defaults::REMIND_LEAD_MINUTES)?,
        high_urgency_card: settings_repo::get_bool_or(db, keys::REMIND_CARD, Defaults::HIGH_URGENCY_CARD)?,
        dnd_from: settings_repo::get(db, keys::DND_FROM)?.filter(|value| !value.trim().is_empty()),
        dnd_to: settings_repo::get(db, keys::DND_TO)?.filter(|value| !value.trim().is_empty()),
        work_start: settings_repo::get_or(db, keys::WORK_START, Defaults::WORK_START)?,
        off_work: settings_repo::get_or(db, keys::OFF_WORK, Defaults::OFF_WORK)?,
    };

    let display = DisplaySettingsView {
        protect: settings_repo::get_bool_or(db, "display.protect", false)?,
        mode: settings_repo::get_or(db, keys::DISPLAY_MODE, Defaults::DISPLAY_MODE)?,
        pinned: settings_repo::get_bool_or(db, keys::ISLAND_PINNED, false)?,
        reduce_motion: settings_repo::get_bool_or(db, keys::REDUCE_MOTION, false)?,
        anchor: settings_repo::get_or(db, keys::ISLAND_ANCHOR, Defaults::ISLAND_ANCHOR)?,
        offset: settings_repo::get_i64_or(db, keys::ISLAND_OFFSET, Defaults::ISLAND_OFFSET)?,
    };

    let privacy = PrivacySettingsView {
        model_notice_accepted: settings_repo::get_bool_or(db, keys::NOTICE_MODEL, false)?,
        wx_risk_accepted: settings_repo::get_bool_or(db, keys::NOTICE_WX, false)?,
    };

    let summary = usage_repo::summary(db)?;
    let caps = crate::runtime::usage::load_caps(db)?;
    let usage = UsageSettingsView {
        today_calls: summary.today_calls,
        month_calls: summary.month_calls,
        today_est_micro: summary.today_est_micro,
        month_est_micro: summary.month_est_micro,
        cap_daily_calls: caps.daily_calls,
        cap_monthly_calls: caps.monthly_calls,
    };

    let advanced = AdvancedSettingsView {
        protocol: crate::pipeline::model_client::Protocol::from_db(db)?,
        model: state.model_name(),
        base_url: state.base_url(),
        key_source: state.key_source().as_str().to_string(),
        update_url: state.update_url(),
        default_update_url: state.preset.update_url.clone(),
        update_ignored_version: state.update_ignored_version(),
    };

    Ok(ConfigView {
        onboard_step,
        onboard_done,
        local_list: settings_repo::get_bool_or(db, keys::LOCAL_LIST, false)?,
        account,
        groups,
        read,
        identity,
        reminders,
        display,
        privacy,
        usage,
        advanced,
    })
}

/// 读取设置。
#[tauri::command]
pub fn cfg_get(state: State<'_, AppState>) -> Result<ConfigView, AppError> {
    build_config_view(state.inner())
}

/// 写入设置并回读（`patch` 中未出现的字段一律保持原值）。
#[tauri::command]
pub fn cfg_patch(state: State<'_, AppState>, patch: ConfigPatch) -> Result<ConfigView, AppError> {
    let state = state.inner();
    apply_patch(state, &patch)?;
    if let Some(display) = &patch.display {
        if let Ok(mut slot) = state.island.lock() {
            if let Some(value) = display.pinned { slot.pinned = value; }
            if let Some(mode) = &display.mode {
                slot.tray_only = mode == "trayOnly";
                if slot.tray_only && slot.state == crate::platform::windows::IslandState::Panel {
                    slot.state = crate::platform::windows::IslandState::Strip;
                }
            }
        }
        if display.anchor.is_some() || display.offset.is_some() || display.mode.is_some() {
            crate::ipc::apply_saved_layout_instant(state);
        }
    }
    if let Some(minutes) = patch.read.as_ref().and_then(|read| read.interval_minutes) {
        state.sched.set_interval_minutes(minutes);
    }
    if let Some(app) = state.app() {
        crate::ipc::emit_or_log(&app, "wp://settings-changed", ());
    }
    crate::ipc::emit_island_view(state);
    build_config_view(state)
}

/// 应用补丁（所有校验失败都返回 `INVALID_ARG`，不做静默纠正）。
pub fn apply_patch(state: &AppState, patch: &ConfigPatch) -> AppResult<()> {
    let db = &state.db;
    let mut pairs: Vec<(&str, String)> = Vec::new();

    if let Some(step) = patch.onboard_step {
        pairs.push((keys::ONBOARD_STEP, step.clamp(0, 5).to_string()));
    }
    if let Some(local) = patch.local_list {
        pairs.push((keys::LOCAL_LIST, bool_text(local)));
    }
    if let Some(done) = patch.onboard_done {
        pairs.push((keys::ONBOARD_DONE, bool_text(done)));
    }

    if let Some(read) = patch.read.as_ref() {
        if let Some(mode) = read.mode.as_deref() {
            require_one_of(mode, &["manual", "scheduled"], "读取模式")?;
            pairs.push((keys::READ_MODE, mode.to_string()));
        }
        if let Some(interval) = read.interval_minutes {
            if interval < 5 || interval > 1440 {
                return Err(AppError::new(ErrCode::InvalidArg).detail("读取间隔需在 5~1440 分钟之间"));
            }
            pairs.push((keys::READ_INTERVAL, interval.to_string()));
        }
        if let Some(days) = read.first_days {
            if days < 1 || days > 90 {
                return Err(AppError::new(ErrCode::InvalidArg).detail("首次读取天数需在 1~90 之间"));
            }
            pairs.push((keys::READ_FIRST_DAYS, days.to_string()));
        }
    }

    if let Some(identity) = patch.identity.as_ref() {
        if let Some(aliases) = identity.my_aliases.as_ref() {
            let cleaned: Vec<String> = aliases
                .iter()
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
                .collect();
            pairs.push((
                keys::MY_ALIASES,
                serde_json::to_string(&cleaned).unwrap_or_else(|_| "[]".to_string()),
            ));
        }
    }

    if let Some(reminders) = patch.reminders.as_ref() {
        if let Some(enabled) = reminders.enabled {
            pairs.push((keys::REMIND_ENABLED, bool_text(enabled)));
        }
        if let Some(lead) = reminders.lead_minutes {
            if lead < 0 || lead > 1440 {
                return Err(AppError::new(ErrCode::InvalidArg).detail("提醒提前量需在 0~1440 分钟之间"));
            }
            pairs.push((keys::REMIND_LEAD, lead.to_string()));
        }
        if let Some(card) = reminders.high_urgency_card {
            pairs.push((keys::REMIND_CARD, bool_text(card)));
        }
        if let Some(from) = reminders.dnd_from.as_deref() {
            pairs.push((keys::DND_FROM, check_hhmm_or_empty(from, "免打扰开始")?));
        }
        if let Some(to) = reminders.dnd_to.as_deref() {
            pairs.push((keys::DND_TO, check_hhmm_or_empty(to, "免打扰结束")?));
        }
        if let Some(start) = reminders.work_start.as_deref() {
            pairs.push((keys::WORK_START, check_hhmm_or_empty(start, "上班时间")?));
        }
        if let Some(end) = reminders.off_work.as_deref() {
            pairs.push((keys::OFF_WORK, check_hhmm_or_empty(end, "下班时间")?));
        }
    }

    if let Some(display) = patch.display.as_ref() {
        if let Some(protect) = display.protect {
            pairs.push(("display.protect", bool_text(protect)));
        }
        if let Some(mode) = display.mode.as_deref() {
            require_one_of(mode, &["island", "trayOnly"], "显示模式")?;
            pairs.push((keys::DISPLAY_MODE, mode.to_string()));
        }
        if let Some(pinned) = display.pinned {
            pairs.push((keys::ISLAND_PINNED, bool_text(pinned)));
        }
        if let Some(reduce) = display.reduce_motion {
            pairs.push((keys::REDUCE_MOTION, bool_text(reduce)));
        }
        if let Some(anchor) = display.anchor.as_deref() {
            require_one_of(anchor, &["top", "left", "right", "bottom"], "贴边位置")?;
            pairs.push((keys::ISLAND_ANCHOR, anchor.to_string()));
        }
        if let Some(offset) = display.offset {
            // 沿边滑动量（相对屏幕中心）；范围给足任何屏幕宽度，落位时再拉回屏内
            let limit = crate::platform::windows::MAX_OFFSET_DIP as i64;
            if offset < -limit || offset > limit {
                return Err(AppError::new(ErrCode::InvalidArg)
                    .detail(format!("沿边偏移需在 -{limit}~{limit} 之间")));
            }
            pairs.push((keys::ISLAND_OFFSET, offset.to_string()));
        }
    }

    if let Some(privacy) = patch.privacy.as_ref() {
        if let Some(accepted) = privacy.model_notice_accepted {
            pairs.push((keys::NOTICE_MODEL, bool_text(accepted)));
        }
        if let Some(accepted) = privacy.wx_risk_accepted {
            pairs.push((keys::NOTICE_WX, bool_text(accepted)));
        }
    }

    let mut test_generation = None;
    let mut service_changed = false;
    let mut destination_changed = false;
    if let Some(advanced) = patch.advanced.as_ref() {
        test_generation = Some(
            state.key_test_generation.lock().map_err(|_| AppError::new(ErrCode::Unknown))?
        );
        if advanced.model.is_some() || advanced.base_url.is_some() || advanced.protocol.is_some() {
            let saved_model = state.model_name();
            let saved_base = state.base_url();
            let saved_protocol = crate::pipeline::model_client::Protocol::from_db(db)?;
            let model = advanced.model.as_deref().unwrap_or(&saved_model).trim();
            if model.is_empty() {
                return Err(AppError::new(ErrCode::InvalidArg).detail("模型名不能为空"));
            }
            let base_url = advanced.base_url.as_deref().unwrap_or(&saved_base).trim().trim_end_matches('/');
            let protocol = advanced.protocol.unwrap_or(saved_protocol);
            protocol.endpoint(base_url, model)?;
            destination_changed = protocol != saved_protocol || base_url != saved_base.trim_end_matches('/');
            service_changed = destination_changed || model != saved_model;
            if destination_changed {
                pairs.push((keys::NOTICE_MODEL, bool_text(false)));
                pairs.push((keys::KEY_VERIFIED_SOURCE, "none".into()));
            }
            pairs.push((keys::PROTOCOL, serde_json::to_string(&protocol)?));
            pairs.push((keys::MODEL, model.to_string()));
            pairs.push((keys::BASE_URL, base_url.to_string()));
        }
        if let Some(update_url) = advanced.update_url.as_deref() {
            let trimmed = update_url.trim();
            if trimmed.is_empty() {
                pairs.push((keys::UPDATE_URL, String::new()));
            } else {
                let normalized = crate::ipc::cmd_update::validate_update_urls(trimmed)?;
                pairs.push((keys::UPDATE_URL, normalized));
            }
        }
        if let Some(ignored) = advanced.update_ignored_version.as_deref() {
            pairs.push((keys::UPDATE_IGNORED_VERSION, ignored.trim().to_string()));
        }
    }

    if let Some(usage) = patch.usage.as_ref() {
        if let Some(cap) = usage.cap_daily_calls {
            pairs.push((keys::CAP_DAILY, cap.max(0).to_string()));
        }
        if let Some(cap) = usage.cap_monthly_calls {
            pairs.push((keys::CAP_MONTHLY, cap.max(0).to_string()));
        }
    }

    if service_changed {
        // 同一事务使旧服务的测试结论失效，空值沿用 key_status 的 None 语义。
        pairs.push((keys::KEY_LAST_TEST, "null".into()));
    }
    let revoke = patch.privacy.as_ref().is_some_and(|p| p.wx_risk_accepted == Some(false));
    if revoke {
        pairs.push((keys::READ_MODE, "manual".into()));
        pairs.push((keys::NOTICE_MODEL, bool_text(false)));
    }
    // 完成全部参数校验后再改变捕获保护。任一窗口或设置写入失败都恢复上一状态。
    if let (Some(app), Some(protect)) = (state.app(), patch.display.as_ref().and_then(|d| d.protect)) {
        use tauri::Manager;
        let previous = settings_repo::get_bool_or(db, "display.protect", false)?;
        let windows = app.webview_windows();
        let apply = |enabled:bool| -> AppResult<()> {
            for window in windows.values() { window.set_content_protected(enabled)?; }
            Ok(())
        };
        if let Err(error) = apply(protect).and_then(|_| settings_repo::set_many(db, &pairs)) {
            for window in windows.values() { let _ = window.set_content_protected(previous); }
            return Err(error);
        }
    } else {
        settings_repo::set_many(db, &pairs)?;
    }
    if revoke || service_changed || patch.privacy.as_ref().is_some_and(|p| p.model_notice_accepted == Some(false)) {
        if let Some(cancel) = state.read_snapshot().cancel {
            cancel.store(true, std::sync::atomic::Ordering::SeqCst);
        }
    }
    if let Some(generation) = test_generation.as_mut().filter(|_| service_changed) {
        **generation += 1;
    }

    if destination_changed {
        state.refresh_credential();
        crate::ipc::set_conn(state, "noKey");
    } else if service_changed {
        state.rebuild_model();
    }
    Ok(())
}

fn bool_text(value: bool) -> String {
    if value {
        "1".to_string()
    } else {
        "0".to_string()
    }
}

fn require_one_of(value: &str, allowed: &[&str], label: &str) -> AppResult<()> {
    if allowed.contains(&value) {
        Ok(())
    } else {
        Err(AppError::new(ErrCode::InvalidArg).detail(format!("{label}取值不合法：{value}")))
    }
}

/// `HH:MM` 或空串（空串表示「关闭」）。
fn check_hhmm_or_empty(value: &str, label: &str) -> AppResult<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    crate::util::parse_hhmm(trimmed)
        .map(|time| time.format("%H:%M").to_string())
        .ok_or_else(|| AppError::new(ErrCode::InvalidArg).detail(format!("{label}需为 HH:MM")))
}

/// 应用信息。
#[tauri::command]
pub fn app_info(state: State<'_, AppState>) -> Result<AppInfoView, AppError> {
    let state = state.inner();
    let wx_version = account_repo::current(&state.db)?.and_then(|row| row.wx_version);
    Ok(AppInfoView {
        version: env!("CARGO_PKG_VERSION").to_string(),
        wx_version,
        win_version: crate::runtime::diagnostics::windows_version(),
        mode: settings_repo::get_or(&state.db, keys::DISPLAY_MODE, Defaults::DISPLAY_MODE)?,
        first_run: settings_repo::is_first_run(&state.db)?,
    })
}

/// 桶计数（跨命令共用，保证各入口口径一致）。
pub fn bucket_counts(state: &AppState) -> AppResult<std::collections::BTreeMap<String, i64>> {
    let (counts, _) = crate::store::todo_repo::counts_for(&state.db, Some(&state.account()))?;
    let mut out = std::collections::BTreeMap::new();
    for bucket in Bucket::ALL {
        out.insert(
            bucket.as_str().to_string(),
            *counts.get(bucket.as_str()).unwrap_or(&0),
        );
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Preset;
    use crate::store::db::Db;

    fn state() -> AppState {
        let db = Db::in_memory().expect("建库");
        let preset = Preset::load().expect("预置");
        AppState::new(db, preset, std::env::temp_dir().join("wepulse-cfg-test"))
    }

    #[test]
    fn 默认设置视图字段齐全() {
        let state = state();
        let view = build_config_view(&state).expect("读取");
        assert_eq!(view.onboard_step, 0);
        assert!(!view.onboard_done);
        assert_eq!(view.read.mode, "scheduled");
        assert_eq!(view.read.interval_minutes, 15);
        assert_eq!(view.display.anchor, "top");
        assert_eq!(view.advanced.key_source, "none");
        assert!(view.advanced.base_url.starts_with("https://"));
        assert_eq!(view.usage.today_calls, 0);
    }

    #[test]
    fn 补丁写入后回读一致() {
        let state = state();
        let patch = ConfigPatch {
            onboard_step: Some(2),
            identity: Some(IdentitySettingsPatch {
                my_aliases: Some(vec![" 小寇 ".to_string(), "".to_string()]),
            }),
            usage: Some(UsageSettingsPatch {
                cap_daily_calls: Some(200),
                cap_monthly_calls: Some(3000),
            }),
            ..Default::default()
        };
        apply_patch(&state, &patch).expect("写入");
        let view = build_config_view(&state).expect("读取");
        assert_eq!(view.onboard_step, 2);
        assert_eq!(view.identity.my_aliases, vec!["小寇".to_string()]);
        assert_eq!(view.usage.cap_daily_calls, Some(200));
        assert_eq!(view.usage.cap_monthly_calls, Some(3000));
    }

    #[test]
    fn 更换识别服务清除旧验证且只在地址变化后重新授权() {
        let state = state();
        let patch = |endpoint: String, model: String| ConfigPatch {
            advanced: Some(AdvancedSettingsPatch {
                model: Some(model),
                base_url: Some(endpoint),
                ..Default::default()
            }),
            ..Default::default()
        };
        let cached = serde_json::json!({"ok": true});
        settings_repo::set_json(&state.db, keys::KEY_LAST_TEST, &cached).unwrap();
        settings_repo::set_bool(&state.db, keys::NOTICE_MODEL, true).unwrap();
        let url = state.base_url();
        let generation = || *state.key_test_generation.lock().unwrap();
        apply_patch(&state, &patch(format!("{url}/"), state.model_name())).unwrap();
        assert_eq!(settings_repo::get_json(&state.db, keys::KEY_LAST_TEST).unwrap(), Some(cached.clone()));
        assert_eq!(generation(), 0);

        apply_patch(&state, &patch(url, "test-model-2".into())).unwrap();
        assert_eq!(settings_repo::get_json(&state.db, keys::KEY_LAST_TEST).unwrap(), Some(serde_json::Value::Null));
        assert!(build_config_view(&state).unwrap().privacy.model_notice_accepted);
        assert_eq!(generation(), 1);

        settings_repo::set_json(&state.db, keys::KEY_LAST_TEST, &cached).unwrap();
        apply_patch(&state, &patch("https://unit-test.invalid/v2".into(), state.model_name())).unwrap();
        assert_eq!(settings_repo::get_json(&state.db, keys::KEY_LAST_TEST).unwrap(), Some(serde_json::Value::Null));
        assert!(!build_config_view(&state).unwrap().privacy.model_notice_accepted);
        assert_eq!(generation(), 2);
    }

    #[test]
    fn 切换协议时废弃旧凭据与授权并拒绝非法目的地() {
        use crate::pipeline::model_client::{Protocol, Credential, KeySource};
        let state = state();
        *state.credential.lock().unwrap() = Credential::new(uuid::Uuid::new_v4().to_string(), KeySource::Dpapi);
        settings_repo::set_bool(&state.db, keys::NOTICE_MODEL, true).unwrap();
        let change = |model: &str| ConfigPatch {
            advanced: Some(AdvancedSettingsPatch {
                model: Some(model.into()),
                protocol: Some(Protocol::Gemini),
                ..Default::default()
            }),
            ..Default::default()
        };
        assert!(apply_patch(&state, &change("test?invalid")).is_err());
        assert_eq!(state.key_source(), KeySource::Dpapi);
        assert_eq!(build_config_view(&state).unwrap().advanced.protocol, Protocol::Chat);
        apply_patch(&state, &change("test-1")).unwrap();
        let view = build_config_view(&state).unwrap();
        assert_eq!(view.advanced.protocol, Protocol::Gemini);
        assert!(!view.privacy.model_notice_accepted);
        assert_eq!(state.key_source(), KeySource::None);
        assert_eq!(settings_repo::get(&state.db, keys::KEY_VERIFIED_SOURCE).unwrap().as_deref(), Some("none"));
        assert_eq!(*state.key_test_generation.lock().unwrap(), 1);
        assert!(!state.model().test().ok);
    }

    #[test]
    fn 非法取值被拒绝() {
        let state = state();
        let patch = ConfigPatch {
            display: Some(DisplaySettingsPatch {
                anchor: Some("center".to_string()),
                ..Default::default()
            }),
            ..Default::default()
        };
        let error = apply_patch(&state, &patch).expect_err("应拒绝");
        assert_eq!(error.code, ErrCode::InvalidArg);
    }
}
