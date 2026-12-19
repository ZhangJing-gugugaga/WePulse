//! 微信数据库密钥来源（**与识别服务 API 密钥无关，不要混用**）。
//!
//! 优先级：
//! ① `WEPULSE_WX_KEY`（开发/自动化验证期由启动进程在内存注入，不落盘）；
//! ② DPAPI 保护缓存文件 `<work_dir>/wx_key.bin`（只存密文）；
//! ③ 都没有 → 明确 `WX_KEY_UNAVAILABLE`。

use std::path::Path;

use crate::error::{AppError, AppResult, ErrCode};

/// 密钥来源种类（诊断只报来源，不报值）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WxKeySource {
    Env,
    Dpapi,
}

/// DPAPI 保护的按库密钥缓存（由 `memkeys` 自动扫描后写入）。
#[derive(Debug, Clone, Default)]
pub(crate) struct CachedKeyMap {
    pub account: String,
    pub keys: std::collections::BTreeMap<String, Vec<u8>>,
}

const CACHE_MAP_FILE: &str = "wx_keys.dat";

/// 解析微信库密钥（32 字节原始密钥，4.x 为 `x'<64 hex>'` 或 32 字节二进制）。
pub fn resolve_key(work_dir: &Path) -> AppResult<Vec<u8>> {
    if let Ok(value) = std::env::var("WEPULSE_WX_KEY") {
        let trimmed = value.trim();
        if trimmed.len() >= 32 {
            return decode_key(trimmed);
        }
    }
    let cache = work_dir.join("wx_key.bin");
    if cache.is_file() {
        let cipher = std::fs::read(&cache)?;
        if let Ok(plain) = crate::platform::win32::dpapi_unprotect(&cipher) {
            if plain.len() == 32 {
                return Ok(plain);
            }
            if let Ok(text) = String::from_utf8(plain) {
                return decode_key(text.trim());
            }
        }
    }
    Err(AppError::new(ErrCode::WxKeyUnavailable))
}

/// Return whether an authorized single key or per-database key map is
/// available. This is intentionally a presence check; no key material is
/// included in diagnostics or returned to the UI.
pub fn has_key_material(work_dir: &Path) -> bool {
    if let Some(path) = key_map_path(work_dir) {
        if load_key_map(&path).map(|map| !map.is_empty()).unwrap_or(false) {
            return true;
        }
    }
    if load_cached_key_map(work_dir)
        .map(|cached| !cached.keys.is_empty())
        .unwrap_or(false)
    {
        return true;
    }
    resolve_key(work_dir).is_ok()
}

/// Resolve the key material for one database relative to `db_storage`.
///
/// The map format follows local-chat-insights:
/// `{ "message/message_0.db": "<64 or 96 hex chars>" }`.
/// A map is read-only and never copied into a snapshot. If no map is present,
/// the legacy single-key provider remains available for existing fixtures and
/// already-authorized deployments.
pub fn resolve_material_for(work_dir: &Path, relative: &str) -> AppResult<Vec<u8>> {
    if let Some(path) = key_map_path(work_dir) {
        if let Ok(values) = load_key_map(&path) {
            if let Some(value) = values
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(relative))
            .map(|(_, value)| value.clone())
            {
                return Ok(value);
            }
        }
    }
    if let Ok(cached) = load_cached_key_map(work_dir) {
        if let Some(value) = cached
            .keys
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case(relative))
            .map(|(_, value)| value.clone())
        {
            return Ok(value);
        }
    }
    resolve_key(work_dir)
}

fn key_map_path(work_dir: &Path) -> Option<std::path::PathBuf> {
    if let Some(value) = std::env::var_os("WEPULSE_WX_KEY_MAP") {
        let path = std::path::PathBuf::from(value);
        if path.is_file() { return Some(path); }
    }
    let path = work_dir.join("wx_keys.json");
    path.is_file().then_some(path)
}

fn load_key_map(path: &Path) -> AppResult<std::collections::BTreeMap<String, Vec<u8>>> {
    let raw = std::fs::read_to_string(path)
        .map_err(|_| AppError::new(ErrCode::WxKeyUnavailable))?;
    let raw = raw.strip_prefix('\u{feff}').unwrap_or(&raw);
    let values: serde_json::Map<String, serde_json::Value> = serde_json::from_str(raw)
        .map_err(|_| AppError::new(ErrCode::WxKeyUnavailable))?;
    let mut result = std::collections::BTreeMap::new();
    for (name, value) in values {
        let normalized = name.replace('\\', "/");
        if normalized.is_empty()
            || normalized.starts_with('/')
            || normalized.split('/').any(|part| part == "..")
            || normalized.contains(':')
        {
            return Err(AppError::new(ErrCode::WxKeyUnavailable));
        }
        let decoded = decode_map_value(&value)?;
        result.insert(normalized, decoded);
    }
    Ok(result)
}

fn decode_map_value(value: &serde_json::Value) -> AppResult<Vec<u8>> {
    if let Some(text) = value.as_str() {
        return decode_material(text);
    }
    if let Some(object) = value.as_object() {
        for key in ["enc_key", "key", "key_hex", "keyHex"] {
            if let Some(text) = object.get(key).and_then(|value| value.as_str()) {
                return decode_material(text);
            }
        }
    }
    Err(AppError::new(ErrCode::WxKeyUnavailable))
}

fn parse_key_values(
    values: &serde_json::Map<String, serde_json::Value>,
) -> AppResult<std::collections::BTreeMap<String, Vec<u8>>> {
    let mut result = std::collections::BTreeMap::new();
    for (name, value) in values {
        let normalized = name.replace('\\', "/");
        if normalized.is_empty()
            || normalized.starts_with('/')
            || normalized.split('/').any(|part| part == "..")
            || normalized.contains(':')
        {
            return Err(AppError::new(ErrCode::WxKeyUnavailable));
        }
        result.insert(normalized, decode_map_value(value)?);
    }
    Ok(result)
}

/// 保存自动解锁得到的按库密钥（DPAPI 保护，只存密文）。
pub(crate) fn save_key_map(
    work_dir: &Path,
    account: &str,
    keys: &std::collections::BTreeMap<String, String>,
) -> AppResult<()> {
    std::fs::create_dir_all(work_dir)?;
    let payload = serde_json::json!({
        "version": 1,
        "account": account,
        "keys": keys,
    });
    let cipher = crate::platform::win32::dpapi_protect(payload.to_string().as_bytes())
        .map_err(|error| AppError::new(ErrCode::WxKeyUnavailable).detail(error))?;
    let target = work_dir.join(CACHE_MAP_FILE);
    let temp = work_dir.join(format!("wx_keys.{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&temp, cipher)?;
    if let Err(error) = std::fs::rename(&temp, &target) {
        let _ = std::fs::remove_file(&temp);
        return Err(error.into());
    }
    Ok(())
}

/// 读取 DPAPI 缓存；不存在、解密失败或格式不对都统一视为没有缓存。
pub(crate) fn load_cached_key_map(work_dir: &Path) -> AppResult<CachedKeyMap> {
    let path = work_dir.join(CACHE_MAP_FILE);
    if !path.is_file() {
        return Err(AppError::new(ErrCode::WxKeyUnavailable));
    }
    let cipher = std::fs::read(&path).map_err(|_| AppError::new(ErrCode::WxKeyUnavailable))?;
    let plain = crate::platform::win32::dpapi_unprotect(&cipher)
        .map_err(|_| AppError::new(ErrCode::WxKeyUnavailable))?;
    let root: serde_json::Value = serde_json::from_slice(&plain)
        .map_err(|_| AppError::new(ErrCode::WxKeyUnavailable))?;
    let object = root
        .as_object()
        .ok_or_else(|| AppError::new(ErrCode::WxKeyUnavailable))?;
    let account = object
        .get("account")
        .and_then(|value| value.as_str())
        .unwrap_or("")
        .to_string();
    let raw_keys = object
        .get("keys")
        .and_then(|value| value.as_object())
        .ok_or_else(|| AppError::new(ErrCode::WxKeyUnavailable))?;
    Ok(CachedKeyMap {
        account,
        keys: parse_key_values(raw_keys)?,
    })
}

/// 保存密钥（DPAPI 保护后落盘，只存密文）。
pub fn save_key(work_dir: &Path, raw: &[u8]) -> AppResult<()> {
    if raw.len() != 32 {
        return Err(AppError::new(ErrCode::InvalidArg).detail("微信密钥必须是 32 字节"));
    }
    std::fs::create_dir_all(work_dir)?;
    let cipher = crate::platform::win32::dpapi_protect(raw)
        .map_err(|error| AppError::new(ErrCode::WxKeyUnavailable).detail(error))?;
    std::fs::write(work_dir.join("wx_key.bin"), cipher)?;
    Ok(())
}

/// 解码 `x'hex'` 或 64 位十六进制串。
fn decode_key(input: &str) -> AppResult<Vec<u8>> {
    let cleaned = input
        .trim()
        .trim_start_matches("x'")
        .trim_start_matches("0x")
        .trim_end_matches('\'')
        .to_string();
    if cleaned.len() == 32 {
        // 32 个可打印字符按原始字节用（部分工具直接给 RAW KEY）
        return Ok(cleaned.as_bytes().to_vec());
    }
    if !matches!(cleaned.len(), 64 | 96) || !cleaned.is_ascii() {
        return Err(AppError::new(ErrCode::WxKeyUnavailable));
    }
    let mut out = Vec::with_capacity(cleaned.len() / 2);
    for index in (0..cleaned.len()).step_by(2) {
        let byte = u8::from_str_radix(&cleaned[index..index + 2], 16)
            .map_err(|_| AppError::new(ErrCode::WxKeyUnavailable))?;
        out.push(byte);
    }
    Ok(out)
}

fn decode_material(input: &str) -> AppResult<Vec<u8>> {
    let value = decode_key(input.trim())?;
    if matches!(value.len(), 32 | 48) { Ok(value) } else { Err(AppError::new(ErrCode::WxKeyUnavailable)) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 十六进制密钥可解码() {
        let hex = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let key = decode_key(hex).expect("解码");
        assert_eq!(key.len(), 32);
        assert_eq!(key[0], 0x01);
    }

    #[test]
    fn 非法密钥返回明确错误() {
        assert!(decode_key(&format!("{}a", "测".repeat(21))).is_err());
        let error = decode_key("not-a-key").expect_err("应报错");
        assert_eq!(error.code, ErrCode::WxKeyUnavailable);
    }

    #[test]
    fn 无来源时返回WX_KEY_UNAVAILABLE() {
        let dir = std::env::temp_dir().join("wepulse-nokey");
        std::env::remove_var("WEPULSE_WX_KEY");
        let error = resolve_key(&dir).expect_err("应报错");
        assert_eq!(error.code, ErrCode::WxKeyUnavailable);
    }

    #[test]
    fn 按数据库相对路径读取已授权派生密钥且拒绝越界路径() {
        let dir = std::env::temp_dir().join(format!("wepulse-key-map-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let value = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        let json = format!("{{\"message\\\\message_0.db\":\"{value}\"}}");
        std::fs::write(
            dir.join("wx_keys.json"),
            format!("\u{feff}{json}"),
        ).unwrap();
        let key = resolve_material_for(&dir, "message/message_0.db").expect("读取按库密钥");
        assert_eq!(key.len(), 32);
        assert!(resolve_material_for(&dir, "../contact/contact.db").is_err());
        assert!(has_key_material(&dir));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
