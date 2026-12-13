//! 数据库句柄：连接、PRAGMA、事务助手。
//!
//! 单连接 + `Mutex`：本项目写入量小（一次读取几十条），无需连接池；
//! WAL + `busy_timeout` 已足够覆盖与微信端只读快照并存的场景。

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use rusqlite::Connection;

use crate::error::{AppError, AppResult, ErrCode};
use crate::store::schema;

/// 线程安全数据库句柄。
#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
    path: PathBuf,
}

/// 同一组仓储操作既能独立运行，也能借用当前事务，避免嵌套锁。
pub trait QueryDb {
    fn with<T>(&self, f: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T>;
}

impl QueryDb for Db {
    fn with<T>(&self, f: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
        Db::with(self, f)
    }
}

impl QueryDb for rusqlite::Transaction<'_> {
    fn with<T>(&self, f: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
        f(self)
    }
}

impl Db {
    /// 打开（或创建）数据库文件并执行迁移。
    pub fn open(path: &Path) -> AppResult<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)?;
        Self::configure(&conn)?;
        schema::migrate(&conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            path: path.to_path_buf(),
        })
    }

    /// 内存库（单测与夹具专用）。
    pub fn in_memory() -> AppResult<Self> {
        let conn = Connection::open_in_memory()?;
        conn.pragma_update(None, "foreign_keys", true)?;
        conn.busy_timeout(std::time::Duration::from_millis(5000))?;
        schema::migrate(&conn)?;
        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            path: PathBuf::from(":memory:"),
        })
    }

    /// WAL / 超时 / 外键。
    fn configure(conn: &Connection) -> AppResult<()> {
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", true)?;
        conn.busy_timeout(std::time::Duration::from_millis(5000))?;
        Ok(())
    }

    /// 数据库文件路径。
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// 借出连接执行只读/单语句操作。
    pub fn with<T>(&self, f: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
        let guard = self.lock()?;
        f(&guard)
    }

    /// 事务包装：闭包返回 `Err` 时回滚。
    pub fn transaction<T>(&self, f: impl FnOnce(&rusqlite::Transaction<'_>) -> AppResult<T>) -> AppResult<T> {
        let mut guard = self.lock()?;
        let tx = guard.transaction()?;
        match f(&tx) {
            Ok(value) => {
                tx.commit()?;
                Ok(value)
            }
            Err(error) => {
                // 主动回滚；失败也只影响日志，不覆盖原始错误
                let _ = tx.rollback();
                Err(error)
            }
        }
    }

    fn lock(&self) -> AppResult<MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| AppError::new(ErrCode::DbError).detail("数据库锁被污染"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 内存库迁移后可写读() {
        let db = Db::in_memory().expect("建库");
        db.with(|conn| {
            conn.execute(
                "INSERT INTO setting(key, value, updated_at) VALUES ('a','b','2026-12-12T00:00:00Z')",
                [],
            )?;
            Ok(())
        })
        .expect("写入");
        let value = db
            .with(|conn| {
                Ok(conn.query_row("SELECT value FROM setting WHERE key='a'", [], |row| {
                    row.get::<_, String>(0)
                })?)
            })
            .expect("读取");
        assert_eq!(value, "b");
    }

    #[test]
    fn 事务失败会回滚() {
        let db = Db::in_memory().expect("建库");
        let result: AppResult<()> = db.transaction(|tx| {
            tx.execute(
                "INSERT INTO setting(key, value, updated_at) VALUES ('x','1','2026-12-12T00:00:00Z')",
                [],
            )?;
            Err(AppError::new(ErrCode::InvalidArg))
        });
        assert!(result.is_err());
        let count = db
            .with(|conn| {
                Ok(conn.query_row("SELECT COUNT(*) FROM setting", [], |row| row.get::<_, i64>(0))?)
            })
            .expect("统计");
        assert_eq!(count, 0);
    }
}
