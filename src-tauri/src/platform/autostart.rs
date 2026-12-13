//! 登录启动只由可见设置窗口主动切换。系统启动项是唯一状态来源。

use crate::error::{AppError, AppResult, ErrCode};
use serde::Serialize;
use std::{io, path::Path};
use winreg::{
    enums::{KEY_QUERY_VALUE, KEY_SET_VALUE, REG_BINARY},
    transaction::Transaction,
    types::ToRegValue,
    RegValue, HKCU,
};

const ENTRY: &str = "WePulse.Desktop";
const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const APPROVED: &str =
    r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StartupPreference {
    Disabled,
    Enabled,
    Conflict,
    Blocked,
    Unconfirmed,
}

fn command_line(path: &Path) -> Option<String> {
    let exe = path.to_str()?;
    if !path.is_absolute() || exe.contains(['"', '\0']) {
        return None;
    }
    let command = format!("\"{exe}\" --autostart");
    (command.encode_utf16().count() < 260).then_some(command)
}

fn optional<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

fn read(path: &str, name: &str) -> io::Result<Option<RegValue<'static>>> {
    optional(
        HKCU.open_subkey_with_flags(path, KEY_QUERY_VALUE)
            .and_then(|key| key.get_raw_value(name)),
    )
}

// StartupApproved 并非稳定的公开协议，只读常见的 Windows 状态，未知格式不推断成功。
fn approval(value: io::Result<Option<RegValue<'_>>>) -> StartupPreference {
    use StartupPreference::*;
    match value {
        Ok(None) => Enabled,
        Ok(Some(v)) if v.vtype == REG_BINARY && v.bytes.len() == 12 => {
            match &v.bytes[..4] {
                [2, 0, 0, 0] if v.bytes[4..].iter().all(|&b| b == 0) => Enabled,
                [3, 0, 0, 0] => Blocked,
                _ => Unconfirmed,
            }
        }
        _ => Unconfirmed,
    }
}

fn preference(name: &str, command: &str, enabled: Option<bool>) -> io::Result<StartupPreference> {
    use StartupPreference::*;
    let expected = command.to_reg_value();
    if let Some(enable) = enabled {
        let tx = Transaction::new()?;
        let rights = KEY_QUERY_VALUE | KEY_SET_VALUE;
        let key = if enable {
            HKCU.create_subkey_transacted_with_flags(RUN, &tx, rights)?.0
        } else {
            match optional(HKCU.open_subkey_transacted_with_flags(RUN, &tx, rights))? {
                Some(key) => key,
                None => return Ok(Disabled),
            }
        };
        match optional(key.get_raw_value(name))? {
            Some(actual) if actual != expected => return Ok(Conflict),
            Some(_) if !enable => key.delete_value(name)?,
            None if enable => key.set_raw_value(name, &expected)?,
            _ => {}
        }
        drop(key);
        tx.commit()?;
    }

    // 必须重新打开真实键核对，不能把写入意图当成 Windows 回执。
    match read(RUN, name)? {
        None if enabled == Some(true) => Err(io::ErrorKind::InvalidData.into()),
        None => Ok(Disabled),
        Some(actual) if actual != expected => Ok(Conflict),
        Some(_) if enabled == Some(false) => Err(io::ErrorKind::InvalidData.into()),
        Some(_) => Ok(approval(read(APPROVED, name))),
    }
}

#[tauri::command]
pub fn startup_preference(
    window: tauri::WebviewWindow,
    enabled: Option<bool>,
) -> AppResult<StartupPreference> {
    if window.label() != super::windows::SETTINGS_LABEL
        || (enabled.is_some() && !window.is_visible().unwrap_or(false))
    {
        return Err(AppError::new(ErrCode::InvalidArg));
    }
    let command = std::env::current_exe()
        .ok()
        .and_then(|path| command_line(&path))
        .ok_or_else(|| AppError {
            user_message: "当前程序路径无法用于登录启动。".into(),
            next_action: "请从较短的本机安装路径启动 WePulse。".into(),
            ..AppError::new(ErrCode::InvalidArg)
        })?;
    preference(ENTRY, &command, enabled).map_err(|_| AppError {
        user_message: if enabled.is_some() {
            "无法确认 Windows 是否已保存本次更改。"
        } else {
            "暂时无法读取 Windows 启动项。"
        }
        .into(),
        next_action: "请在 Windows 设置的「应用 → 启动」中检查后重试。".into(),
        retryable: true,
        ..AppError::new(ErrCode::Unknown)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use StartupPreference::*;

    #[test]
    fn 仅使用带引号且长度合法的程序绝对路径() {
        assert_eq!(
            command_line(Path::new(r"C:\测试 目录\wepulse.exe")).unwrap(),
            r#""C:\测试 目录\wepulse.exe" --autostart"#
        );
        assert!(command_line(Path::new("wepulse.exe")).is_none());
        assert!(command_line(Path::new(r#"C:\bad" --test"#)).is_none());
        let long = format!(r"C:\{}\wepulse.exe", "📅".repeat(125));
        assert!(command_line(Path::new(&long)).is_none());
    }

    #[test]
    fn 不覆盖系统禁用或将未知格式判为启动成功() {
        let binary = |bytes: [u8; 12]| {
            approval(Ok(Some(RegValue { vtype: REG_BINARY, bytes: bytes.to_vec().into() })))
        };
        let mut flag = [0; 12];
        flag[0] = 2;
        assert_eq!(binary(flag), Enabled);
        flag[0] = 3;
        flag[11] = 1;
        assert_eq!(binary(flag), Blocked);
        flag[0] = 8;
        assert_eq!(binary(flag), Unconfirmed);
        assert_eq!(approval(Ok(Some("bad".to_reg_value()))), Unconfirmed);
        assert_eq!(approval(Err(io::ErrorKind::PermissionDenied.into())), Unconfirmed);
    }

    #[test]
    #[ignore = "仅在 Windows 明确执行，使用独立随机名称并在退出时恢复"]
    fn 临时登录启动项可撤销且拒绝接管异路径() {
        struct TemporaryEntry(String, String);
        impl Drop for TemporaryEntry {
            fn drop(&mut self) {
                let _ = preference(&self.0, &self.1, Some(false));
            }
        }

        let name = format!("WePulse.Test.{}", uuid::Uuid::new_v4());
        let command = command_line(&std::env::current_exe().unwrap()).unwrap();
        let original = read(RUN, ENTRY).unwrap();
        assert!(read(RUN, &name).unwrap().is_none());
        assert!(read(APPROVED, &name).unwrap().is_none());
        let guard = TemporaryEntry(name.clone(), command.clone());
        let check = |enabled| preference(&name, &command, enabled).unwrap();
        assert_eq!(check(None), Disabled);
        assert_eq!(check(Some(true)), Enabled);
        assert_eq!(check(None), Enabled);
        assert_eq!(check(Some(true)), Enabled);
        for value in [None, Some(true), Some(false)] {
            assert_eq!(preference(&name, "different", value).unwrap(), Conflict);
        }
        assert_eq!(check(None), Enabled);
        assert_eq!(check(Some(false)), Disabled);
        assert_eq!(check(Some(false)), Disabled);
        drop(guard);
        assert!(read(RUN, &name).unwrap().is_none());
        assert!(read(APPROVED, &name).unwrap().is_none());
        assert!(read(RUN, ENTRY).unwrap() == original);
    }
}
