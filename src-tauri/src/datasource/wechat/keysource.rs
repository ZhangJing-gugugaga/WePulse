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
    if cleaned.len() != 64 || !cleaned.is_ascii() {
        return Err(AppError::new(ErrCode::WxKeyUnavailable));
    }
    let mut out = Vec::with_capacity(32);
    for index in (0..64).step_by(2) {
        let byte = u8::from_str_radix(&cleaned[index..index + 2], 16)
            .map_err(|_| AppError::new(ErrCode::WxKeyUnavailable))?;
        out.push(byte);
    }
    Ok(out)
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
}
