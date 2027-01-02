//! 应用状态：一次装配，处处复用。
//!
//! `AppState` 由 Tauri `manage()` 注入，命令通过 `State<'_, AppState>` 取用。
//! 所有可变字段都用 `Mutex` 包住；`AppHandle` 延迟注入（`setup` 阶段）。

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tauri::AppHandle;

use crate::config::Preset;
use crate::domain::model::{GroupRule, IslandView};
use crate::error::{AppError, AppResult, ErrCode};
use crate::pipeline::model_client::{self, Credential, KeySource, OpenAiCompatClient};
use crate::pipeline::{MockModel, ModelClient};
use crate::platform::windows::{Anchor, IslandState};
use crate::store::db::Db;
use crate::store::{group_repo, settings_repo};

/// 浮层缓存（不落库，只影响窗口表现）。
#[derive(Debug, Clone)]
pub struct IslandCache {
    pub state: IslandState,
    pub anchor: Anchor,
    pub pinned: bool,
    pub tray_only: bool,
    pub reading: bool,
    pub conn: String,

}

impl Default for IslandCache {
    fn default() -> Self {
        Self {
            state: IslandState::Strip,
            anchor: Anchor::Top,
            pinned: false,
            tray_only: false,
            reading: false,
            conn: "disconnected".to_string(),
        }
    }
}

/// 读取运行态。
///
/// `per_group` 是**唯一事实来源**：`read_state` 快照直接读它，
/// `wp://read-progress` 事件载荷也从它派生（两处同源，见 `read_service::record_progress`）。
#[derive(Debug, Clone, Default)]
pub struct ReadRuntime {
    pub running: bool,
    pub run_id: Option<String>,
    pub trigger: Option<String>,
    pub started_at: Option<String>,
    pub total_groups: i64,
    pub done_groups: i64,
    pub cancel: Option<Arc<std::sync::atomic::AtomicBool>>,
    /// 每个已选群一条进度；运行中随阶段推进，结束后保留最后一次结果。
    pub per_group: Vec<crate::runtime::read_service::GroupProgress>,
    /// 上次广播进度事件的时间点（节流用：事件 ≤ 每 300ms 一条）。
    pub last_emit: Option<std::time::Instant>,
}

/// 提醒暂停状态。
#[derive(Debug, Clone, Default)]
pub struct NotifyState {
    pub(crate) message: Option<(String, i64, std::time::Instant)>,
    pub last_failure: Option<String>,
    pub paused_until: Option<String>,
}

/// 应用状态。
pub struct AppState {
    pub(crate) avatars: Mutex<Option<crate::ipc::cmd_avatars::Plan>>,
    pub(crate) integration: Mutex<Option<Arc<crate::ipc::cmd_integration::Service>>>,
    pub lock_attempts: Mutex<crate::ipc::cmd_lock::Attempts>,
    pub locked: std::sync::atomic::AtomicBool,
    pub(crate) chat_watch: Mutex<crate::runtime::chat_watch::Runtime>,
    pub db: Db,
    pub preset: Preset,
    pub work_dir: PathBuf,
    /// 凭据（启动时与 `key_test_and_save` 后各判定一次，不做热加载）
    pub credential: Mutex<Option<Credential>>,
    /// 短时保护服务设置和测试结果写入。等待网络时释放锁，返回时核对序号。
    pub(crate) key_test_generation: Mutex<u64>,
    /// 识别客户端（真实或测试夹具）
    pub model: Mutex<Arc<dyn ModelClient>>,
    pub island: Mutex<IslandCache>,
    pub read: Mutex<ReadRuntime>,
    pub notify: Mutex<NotifyState>,
    /// 定时读取调度器（`lib.rs` 启动时挂 tick；托盘退出前必须 `stop()`）。
    pub sched: crate::runtime::scheduler::Scheduler,
    /// 全局取消位（读取与调度共用）。
    pub cancel: Arc<std::sync::atomic::AtomicBool>,
    pub account_id: Mutex<Option<String>>,
    pub app: Mutex<Option<AppHandle>>,
    /// 布局序号（单调递增）：用于**打断**正在进行的平滑移动。
    ///
    /// 拖动时前端会连续上报布局，如果每个请求都完整滑完，动画会排队成「抽搐瞬移」；
    /// 新请求推进序号后，旧动画在下一帧检测到序号变化即让位，只保留最新目标。
    pub island_seq: AtomicU64,
}

impl AppState {
    /// 构造：打开数据库、解析凭据、按需装配客户端。
    pub fn new(db: Db, preset: Preset, work_dir: PathBuf) -> Self {
        let credential = verified_credential(&db);
        let model = build_model(&preset, &db, &credential);
        Self {
            integration: Mutex::default(),
            avatars: Mutex::default(),
            lock_attempts: Mutex::default(),
            locked: std::sync::atomic::AtomicBool::new(false),
            chat_watch: Mutex::default(),
            db,
            preset,
            work_dir,
            credential: Mutex::new(credential),
            key_test_generation: Mutex::new(0),
            model: Mutex::new(model),
            island: Mutex::new(IslandCache::default()),
            read: Mutex::new(ReadRuntime::default()),
            notify: Mutex::new(NotifyState::default()),
            sched: crate::runtime::scheduler::Scheduler::new(),
            cancel: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            account_id: Mutex::new(None),
            app: Mutex::new(None),
            island_seq: AtomicU64::new(0),
        }
    }

    /// 推进布局序号并返回本次令牌（用于打断旧动画）。
    pub fn bump_island_seq(&self) -> u64 {
        self.island_seq.fetch_add(1, Ordering::SeqCst) + 1
    }

    /// 注入 `AppHandle`（`setup` 调用一次）。
    pub fn attach(&self, app: AppHandle) {
        if let Ok(mut slot) = self.app.lock() {
            *slot = Some(app);
        }
    }

    /// 取 `AppHandle`。
    pub fn app(&self) -> Option<AppHandle> {
        self.app.lock().ok().and_then(|slot| slot.clone())
    }

    /// 当前帐号 id（未探测到时为空串）。
    pub fn account(&self) -> String {
        self.account_id
            .lock()
            .ok()
            .and_then(|slot| slot.clone())
            .unwrap_or_default()
    }

    /// 设置当前帐号。
    pub fn set_account(&self, id: &str) {
        if let Ok(mut slot) = self.account_id.lock() {
            if slot.as_deref() == Some(id) { return; }
            *slot = Some(id.to_string());
        }
        crate::ipc::cmd_avatars::clear(self);
    }

    /// 取识别客户端。
    pub fn model(&self) -> Arc<dyn ModelClient> {
        self.model
            .lock()
            .map(|slot| slot.clone())
            .unwrap_or_else(|_| Arc::new(MockModel::default()))
    }

    /// 读取运行态快照（`read_state` 与测试共用同一份派生，避免两套口径）。
    pub fn read_snapshot(&self) -> ReadRuntime {
        self.read
            .lock()
            .map(|slot| slot.clone())
            .unwrap_or_default()
    }

    /// 重新解析凭据并重建客户端（`key_test_and_save` / `key_clear` 后调用）。
    pub fn refresh_credential(&self) {
        let credential = verified_credential(&self.db);
        let model = build_model(&self.preset, &self.db, &credential);
        if let Ok(mut slot) = self.model.lock() {
            *slot = model;
        }
        if let Ok(mut slot) = self.credential.lock() {
            *slot = credential;
        }
    }

    /// 只按当前内存凭据重建客户端（改了 baseUrl / 模型名时用，**不重新读盘**）。
    pub fn rebuild_model(&self) {
        let credential = self
            .credential
            .lock()
            .map(|slot| slot.clone())
            .unwrap_or(None);
        let model = build_model(&self.preset, &self.db, &credential);
        if let Ok(mut slot) = self.model.lock() {
            *slot = model;
        }
    }

    /// 当前密钥来源（只报来源，绝不回显密钥）。
    pub fn key_source(&self) -> KeySource {
        self.credential
            .lock()
            .ok()
            .and_then(|slot| slot.as_ref().map(|credential| credential.source))
            .unwrap_or(KeySource::None)
    }

    /// 高级设置里的 baseUrl / model（回退预置）。
    pub fn base_url(&self) -> String {
        settings_repo::get_or(&self.db, crate::config::keys::BASE_URL, &self.preset.base_url)
            .unwrap_or_else(|_| self.preset.base_url.clone())
    }

    /// 高级设置里的模型名（回退预置）。
    pub fn model_name(&self) -> String {
        settings_repo::get_or(&self.db, crate::config::keys::MODEL, &self.preset.model)
            .unwrap_or_else(|_| self.preset.model.clone())
    }

    /// 在线更新源地址（留空回退预置地址；支持多行或逗号分隔多个备用地址）。
    pub fn update_url(&self) -> String {
        settings_repo::get(&self.db, crate::config::keys::UPDATE_URL)
            .ok()
            .flatten()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| self.preset.update_url.clone())
    }

    /// 用户点击「忽略此版本」记住的版本号。
    pub fn update_ignored_version(&self) -> Option<String> {
        settings_repo::get(&self.db, crate::config::keys::UPDATE_IGNORED_VERSION)
            .ok()
            .flatten()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    }

    /// 群规则（预筛与归属判定用）。
    pub fn group_rules(&self) -> AppResult<Vec<GroupRule>> {
        let aliases = settings_repo::get_string_list(&self.db, crate::config::keys::MY_ALIASES)?;
        Ok(group_repo::list_for(&self.db, &self.account())?
            .into_iter()
            .map(|group| GroupRule {
                group_id: group.id,
                selected: group.selected,
                paused: group.paused,
                policy: group.policy,
                my_aliases: if group.my_aliases.is_empty() {
                    aliases.clone()
                } else {
                    group.my_aliases
                },
            })
            .collect())
    }

    /// 工作时钟（「上班前/下班前」用它）。
    pub fn clock(&self) -> crate::domain::timeparse::ClockSettings {
        let work_start = settings_repo::get_or(
            &self.db,
            crate::config::keys::WORK_START,
            crate::config::Defaults::WORK_START,
        )
        .ok()
        .and_then(|value| crate::util::parse_hhmm(&value))
        .unwrap_or_else(|| crate::util::parse_hhmm("09:00").expect("默认值合法"));
        let off_work = settings_repo::get_or(
            &self.db,
            crate::config::keys::OFF_WORK,
            crate::config::Defaults::OFF_WORK,
        )
        .ok()
        .and_then(|value| crate::util::parse_hhmm(&value))
        .unwrap_or_else(|| crate::util::parse_hhmm("18:00").expect("默认值合法"));
        crate::domain::timeparse::ClockSettings { work_start, off_work }
    }

    /// 分析参数。
    pub fn analyze_settings(&self) -> crate::pipeline::analyze::AnalyzeSettings {
        let lead = settings_repo::get_i64_or(
            &self.db,
            crate::config::keys::REMIND_LEAD,
            crate::config::Defaults::REMIND_LEAD_MINUTES,
        )
        .unwrap_or(crate::config::Defaults::REMIND_LEAD_MINUTES);
        crate::pipeline::analyze::AnalyzeSettings {
            clock: self.clock(),
            earlier_after_days: crate::config::Defaults::EARLIER_AFTER_DAYS,
            remind_lead_minutes: lead,
        }
    }

    /// 当前灵动岛视图（由缓存 + 待办计数拼出）。
    pub fn island_view(&self) -> IslandView {
        let (counts, overdue) = crate::store::todo_repo::counts_for(&self.db, Some(&self.account())).unwrap_or_default();
        let cache = self.island.lock().map(|slot| slot.clone()).unwrap_or_default();
        let pending_analysis = crate::store::queue_repo::pending_count_for(&self.db, &self.account()).unwrap_or(0);
        let paused = self
            .notify
            .lock()
            .map(|slot| slot.until_iso().is_some())
            .unwrap_or(false);

        let mine = *counts.get("mine").unwrap_or(&0);
        let follow_up = *counts.get("followUp").unwrap_or(&0);
        let confirm = *counts.get("confirm").unwrap_or(&0);
        let pending = mine + follow_up + confirm;

        let top_priority = if cache.conn == "noKey" {
            crate::domain::model::TopPriority {
                kind: "error".to_string(),
                text: "还没有填写密钥".to_string(),
                tone: "danger".to_string(),
            }
        } else if overdue > 0 {
            crate::domain::model::TopPriority {
                kind: "overdue".to_string(),
                text: format!("{overdue} 条已过期"),
                tone: "danger".to_string(),
            }
        } else if cache.reading {
            crate::domain::model::TopPriority {
                kind: "reading".to_string(),
                text: "正在读取群消息".to_string(),
                tone: "neutral".to_string(),
            }
        } else if paused {
            crate::domain::model::TopPriority {
                kind: "paused".to_string(),
                text: "提醒已暂停".to_string(),
                tone: "warn".to_string(),
            }
        } else if pending > 0 {
            crate::domain::model::TopPriority {
                kind: "todo".to_string(),
                text: format!("{mine} 条待我处理"),
                tone: "neutral".to_string(),
            }
        } else {
            crate::domain::model::TopPriority {
                kind: "empty".to_string(),
                text: "暂无待办".to_string(),
                tone: "neutral".to_string(),
            }
        };

        IslandView {
            state: cache.state.as_str().to_string(),
            anchor: cache.anchor.as_str().to_string(),
            pending_count: pending,
            mine_count: mine,
            follow_up_count: follow_up,
            confirm_count: confirm,
            overdue_count: overdue,
            reading: cache.reading,
            paused,
            model_pending: pending_analysis,
            conn: cache.conn,
            top_priority,
        }
    }
}

impl NotifyState {
    /// 是否仍在暂停期。
    pub fn until_iso(&self) -> Option<String> {
        let until = self.paused_until.as_deref()?;
        let until_at = crate::util::parse_iso_utc(until)?;
        let now = crate::util::parse_iso_utc(&crate::util::now_utc())?;
        if until_at > now {
            Some(until.to_string())
        } else {
            None
        }
    }
}

// 回放不继承桌面用户凭据。切换目的地后只允许该服务验证过的来源，
// 即使下次启动环境变量消失，也不能回退到旧服务保存在磁盘上的密钥。
fn verified_credential(db: &Db) -> Option<Credential> {
    if db.path() == std::path::Path::new(":memory:") {
        return None;
    }
    let source = settings_repo::get(db, crate::config::keys::KEY_VERIFIED_SOURCE).ok()?;
    if source.as_deref() == Some("none") {
        return None;
    }
    let credential = model_client::resolve_credential()?;
    source.as_deref().is_none_or(|s| s == credential.source.as_str()).then_some(credential)
}

/// 按凭据装配客户端：无密钥时也不构造网络客户端，返回一个永远报 `MODEL_NO_KEY` 的空实现。
fn build_model(
    preset: &Preset,
    db: &Db,
    credential: &Option<Credential>,
) -> Arc<dyn ModelClient> {
    let Some(credential) = credential.as_ref() else {
        // 无密钥时也**不构造**网络客户端，避免任何「误发请求」的可能
        return Arc::new(MissingKeyModel);
    };
    let (Ok(base_url), Ok(model), Ok(protocol)) = (
        settings_repo::get_or(db, crate::config::keys::BASE_URL, &preset.base_url),
        settings_repo::get_or(db, crate::config::keys::MODEL, &preset.model),
        model_client::Protocol::from_db(db),
    ) else { return Arc::new(MissingKeyModel); };
    Arc::new(OpenAiCompatClient::new(
        &base_url,
        &model,
        preset.timeout_ms,
        Some(credential.clone()),
    ).with_protocol(protocol))
}

/// 无密钥占位客户端：任何调用都返回 `MODEL_NO_KEY`（不去请求网络）。
#[derive(Debug)]
struct MissingKeyModel;

impl ModelClient for MissingKeyModel {
    fn model_name(&self) -> String {
        "none".to_string()
    }

    fn analyze(&self, _context: &crate::domain::model::Context) -> AppResult<crate::pipeline::ModelResult> {
        Err(AppError::new(ErrCode::ModelNoKey))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::Preset;

    fn state() -> AppState {
        let db = Db::in_memory().expect("建库");
        let preset = Preset::load().expect("预置");
        AppState::new(db, preset, std::env::temp_dir().join("wepulse-state-test"))
    }

    #[test]
    fn 无密钥时不构造真实客户端() {
        std::env::remove_var(crate::pipeline::model_client::ENV_KEY_NAME);
        let state = state();
        let client = state.model();
        let error = client
            .analyze(&crate::domain::model::Context {
                group_id: "g".to_string(),
                group_name: "g".to_string(),
                my_aliases: vec![],
                messages: vec![],
                references: vec![],
                candidate_todos: vec![],
            })
            .expect_err("应报错");
        assert_eq!(error.code, ErrCode::ModelNoKey);
    }

    #[test]
    fn 灵动岛视图默认静默态() {
        let state = state();
        let view = state.island_view();
        assert_eq!(view.state, "strip");
        assert_eq!(view.pending_count, 0);
        assert_eq!(view.top_priority.kind, "empty");
    }
}
