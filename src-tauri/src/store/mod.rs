//! 仓储门面：对外只暴露 `Db` 与各 repo 模块。
//!
//! 依赖方向：`ipc` / `runtime` / `pipeline` → `store`；`store` 只依赖 `domain::model` 与 `error`。

pub mod article_repo;
pub mod account_repo;
pub mod coverage_repo;
pub mod db;
pub mod first_read;
pub mod diag_repo;
pub mod group_repo;
pub mod message_repo;
pub mod queue_repo;
pub mod rule_repo;
pub mod schema;
pub mod settings_repo;
pub mod todo_repo;
pub mod usage_repo;

pub use db::Db;
