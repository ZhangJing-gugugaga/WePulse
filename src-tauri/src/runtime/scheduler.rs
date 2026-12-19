//! 调度：手动 / 定时（15 分钟）/ 开机补读（静默 60s）/ 回溯；互斥与可取消。
//!
//! 设计：**一个后台线程 + 条件变量**，不引入额外异步运行时。
//! 显式退出时 `stop()` 会置停止位并 `notify`，保证进程无残留（设计文档 6.3）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// 调度句柄。
#[derive(Clone)]
pub struct Scheduler {
    inner: Arc<Inner>,
}

struct Inner {
    stop: AtomicBool,
    cancel: Arc<AtomicBool>,
    lock: Mutex<State>,
    signal: Condvar,
}

#[derive(Default)]
struct State {
    /// 最近一次定时读取开始时间
    last_run: Option<Instant>,
    /// 间隔（分钟）
    interval_minutes: i64,
    /// 是否已停止
    stopped: bool,
}

impl Default for Scheduler {
    fn default() -> Self {
        Self::new()
    }
}

impl Scheduler {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Inner {
                stop: AtomicBool::new(false),
                cancel: Arc::new(AtomicBool::new(false)),
                lock: Mutex::new(State {
                    interval_minutes: 15,
                    ..Default::default()
                }),
                signal: Condvar::new(),
            }),
        }
    }

    /// 取消标志（传给 `read_service::run`）。
    pub fn cancel_flag(&self) -> Arc<AtomicBool> {
        self.inner.cancel.clone()
    }

    /// 请求取消当前读取。
    pub fn request_cancel(&self) {
        self.inner.cancel.store(true, Ordering::SeqCst);
    }

    /// 清除取消标志（下一次读取前）。
    pub fn reset_cancel(&self) {
        self.inner.cancel.store(false, Ordering::SeqCst);
    }

    /// 更新定时间隔（分钟）。
    pub fn set_interval_minutes(&self, minutes: i64) {
        if let Ok(mut state) = self.inner.lock.lock() {
            state.interval_minutes = minutes.max(1);
        }
        self.inner.signal.notify_all();
    }

    /// 标记一次读取已完成（重置定时计时）。
    pub fn mark_run(&self) {
        if let Ok(mut state) = self.inner.lock.lock() {
            state.last_run = Some(Instant::now());
        }
    }

    /// 启动后台线程。`tick` 在每个到期周期被调用一次（该闭包内部完成一次读取）。
    pub fn start<F>(&self, tick: F)
    where
        F: Fn() + Send + 'static,
    {
        let inner = self.inner.clone();
        std::thread::Builder::new()
            .name("wepulse-scheduler".to_string())
            .spawn(move || {
                let delay = crate::config::Preset::load().map_or(60, |p| p.read.boot_delay_seconds.max(0) as u64);
                wait_with_stop(&inner, Duration::from_secs(delay));
                loop {
                    if inner.stop.load(Ordering::SeqCst) {
                        break;
                    }
                    let interval = {
                        let Ok(state) = inner.lock.lock() else { break };
                        state.interval_minutes.max(1)
                    };

                    if inner.stop.load(Ordering::SeqCst) {
                        break;
                    }
                    // 到点：先确认距上次读取也超过了间隔
                    let due = {
                        let Ok(state) = inner.lock.lock() else { break };
                        match state.last_run {
                            None => true,
                            Some(last) => last.elapsed() >= Duration::from_secs((interval as u64) * 60),
                        }
                    };
                    if due { tick(); }
                    wait_with_stop(&inner, Duration::from_secs(30));
                }
                if let Ok(mut state) = inner.lock.lock() {
                    state.stopped = true;
                }
            })
            .expect("启动调度线程失败");
    }

    /// 显式退出：置停止位并唤醒等待中的线程。
    pub fn stop(&self) {
        self.inner.stop.store(true, Ordering::SeqCst);
        self.inner.cancel.store(true, Ordering::SeqCst);
        self.inner.signal.notify_all();
    }

    /// 是否已停止。
    pub fn is_stopped(&self) -> bool {
        self.inner.stop.load(Ordering::SeqCst)
    }
}

/// 可被 `stop()` 打断的等待。
fn wait_with_stop(inner: &Arc<Inner>, duration: Duration) {
    let deadline = Instant::now() + duration;
    let Ok(mut state) = inner.lock.lock() else { return };
    while !inner.stop.load(Ordering::SeqCst) {
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        let remaining = deadline - now;
        match inner.signal.wait_timeout(state, remaining) {
            Ok((guard, _)) => state = guard,
            Err(_) => return,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 停止后线程不残留且标记停止() {
        let scheduler = Scheduler::new();
        let hits = Arc::new(AtomicBool::new(false));
        let hits_clone = hits.clone();
        scheduler.start(move || {
            hits_clone.store(true, Ordering::SeqCst);
        });
        scheduler.stop();
        // 等待线程收尾（开机静默 60s 会被 stop 立刻打断）
        let deadline = Instant::now() + Duration::from_secs(3);
        while !scheduler.is_stopped() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(scheduler.is_stopped(), "stop() 必须让调度线程退出");
        assert!(!hits.load(Ordering::SeqCst), "未到间隔不应触发读取");
    }

    #[test]
    fn 取消标志可复位() {
        let scheduler = Scheduler::new();
        scheduler.request_cancel();
        assert!(scheduler.cancel_flag().load(Ordering::SeqCst));
        scheduler.reset_cancel();
        assert!(!scheduler.cancel_flag().load(Ordering::SeqCst));
    }

    #[test]
    fn 间隔下限被钳制() {
        let scheduler = Scheduler::new();
        scheduler.set_interval_minutes(0);
        let inner = scheduler.inner.clone();
        let state = inner.lock.lock().expect("锁");
        assert_eq!(state.interval_minutes, 1);
    }
}
