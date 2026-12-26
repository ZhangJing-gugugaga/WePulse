//! 领域层出口（纯逻辑，不碰数据库与文件系统，便于表驱动单测）。

pub mod attribution;
pub mod reply;
pub mod merge;
pub mod model;
pub mod notify_rules;
pub mod timeparse;
pub mod todo_rules;

pub use model::*;
