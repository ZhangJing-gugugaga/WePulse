//! `PageCipher`：逐页 HMAC 认证 + AES-256-CBC 解密（移植群迹 `page_cipher` 的算法骨架）。
//!
//! 页布局（与上游 4096/80 档一致）：
//! ```text
//! [0 .. 4016)   密文（4016 = 4096 - 80，恰为 251 个 16 字节块，无 padding）
//! [4016 .. 4080) HMAC-SHA512 认证码（64 字节，覆盖密文）
//! [4080 .. 4096) IV（16 字节）
//! ```
//! 密钥派生：PBKDF2-HMAC-SHA512，迭代 256000 次，取 32 字节。
//!
//! 诚实边界：本机没有 `xwechat_files`（设计文档 0 节），**真库未在本机验证**；
//! 本模块的正确性由「加密后再解密」的往返单测保证，真机对照方法见 `README.md`。

use aes::cipher::{BlockDecryptMut, BlockEncryptMut, KeyIvInit};
use hmac::{Hmac, Mac};
use sha2::Sha512;

type Aes256CbcDec = cbc::Decryptor<aes::Aes256>;
type Aes256CbcEnc = cbc::Encryptor<aes::Aes256>;
type HmacSha512 = Hmac<Sha512>;

/// 页大小。
pub const PAGE_SIZE: usize = 4096;
/// 页尾保留区（HMAC 64 + IV 16）。
pub const RESERVE: usize = 80;
/// 可解密的密文长度。
pub const CIPHER_LEN: usize = PAGE_SIZE - RESERVE;
/// 默认迭代次数。
pub const KDF_ROUNDS: u32 = 256_000;

/// 单页解密器。
#[derive(Clone)]
pub struct PageCipher {
    key: [u8; 32],
}

impl std::fmt::Debug for PageCipher {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PageCipher([REDACTED_KEY])")
    }
}

impl PageCipher {
    /// 由密钥材料与盐派生（盐在真实库里取库文件前 16 字节）。
    pub fn derive(material: &[u8], salt: &[u8], rounds: u32) -> Self {
        let mut key = [0u8; 32];
        pbkdf2::pbkdf2_hmac::<Sha512>(material, salt, rounds, &mut key);
        Self { key }
    }

    /// 用现成 32 字节密钥构造（夹具测试用）。
    pub fn from_key(key: [u8; 32]) -> Self {
        Self { key }
    }

    /// 校验单页 HMAC。
    pub fn verify_page(&self, page: &[u8]) -> bool {
        if page.len() != PAGE_SIZE {
            return false;
        }
        let Ok(mut mac) = HmacSha512::new_from_slice(&self.key) else {
            return false;
        };
        mac.update(&page[..CIPHER_LEN]);
        let expected = mac.finalize().into_bytes();
        // 常数时间比较
        let mut diff = 0u8;
        for (index, byte) in expected.iter().enumerate() {
            diff |= byte ^ page[CIPHER_LEN + index];
        }
        diff == 0
    }

    /// 解密单页；认证失败返回 `None`（调用方按 `WX_KEY_UNAVAILABLE` 处理）。
    pub fn decrypt_page(&self, page: &[u8]) -> Option<Vec<u8>> {
        if !self.verify_page(page) {
            return None;
        }
        let iv = &page[PAGE_SIZE - 16..];
        decrypt_blocks(&self.key, iv, &page[..CIPHER_LEN])
    }

    /// 加密单页——**仅供夹具与单测**生成对照数据，绝不对微信目录使用。
    pub fn encrypt_page_for_fixture(&self, plain: &[u8], iv: [u8; 16]) -> Vec<u8> {
        let mut padded = plain.to_vec();
        padded.resize(CIPHER_LEN, 0);
        let ciphertext = encrypt_blocks(&self.key, &iv, &padded);
        let mut mac = HmacSha512::new_from_slice(&self.key).expect("HMAC 接受任意长度 key");
        mac.update(&ciphertext);
        let tag = mac.finalize().into_bytes();
        let mut page = Vec::with_capacity(PAGE_SIZE);
        page.extend_from_slice(&ciphertext);
        page.extend_from_slice(&tag);
        page.extend_from_slice(&iv);
        page
    }
}

fn decrypt_blocks(key: &[u8; 32], iv: &[u8], data: &[u8]) -> Option<Vec<u8>> {
    if data.len() % 16 != 0 {
        return None;
    }
    let mut buffer = data.to_vec();
    let mut cipher = Aes256CbcDec::new(key.into(), iv.into());
    for chunk in buffer.chunks_mut(16) {
        let block = aes::cipher::generic_array::GenericArray::from_mut_slice(chunk);
        cipher.decrypt_block_mut(block);
    }
    Some(buffer)
}

fn encrypt_blocks(key: &[u8; 32], iv: &[u8], data: &[u8]) -> Vec<u8> {
    let mut buffer = data.to_vec();
    buffer.resize(buffer.len().div_ceil(16) * 16, 0);
    let mut cipher = Aes256CbcEnc::new(key.into(), iv.into());
    for chunk in buffer.chunks_mut(16) {
        let block = aes::cipher::generic_array::GenericArray::from_mut_slice(chunk);
        cipher.encrypt_block_mut(block);
    }
    buffer
}

/// 文件级解密：把整库逐页解密到新文件。返回页数与是否全部通过认证。
pub fn decrypt_database(cipher: &PageCipher, source: &std::path::Path, target: &std::path::Path) -> std::io::Result<(usize, bool)> {
    let bytes = std::fs::read(source)?;
    let mut out = Vec::with_capacity(bytes.len());
    let mut pages = 0usize;
    let mut all_ok = true;
    for page in bytes.chunks(PAGE_SIZE) {
        pages += 1;
        if page.len() < PAGE_SIZE {
            all_ok = false;
            out.extend_from_slice(page);
            continue;
        }
        match cipher.decrypt_page(page) {
            Some(plain) => out.extend_from_slice(&plain),
            None => {
                all_ok = false;
                out.extend_from_slice(&page[..CIPHER_LEN]);
            }
        }
    }
    std::fs::write(target, &out)?;
    Ok((pages, all_ok))
}

/// 校验一页的 HMAC（供「正确/错误密钥」单测与诊断用）。
pub fn page_authentic(cipher: &PageCipher, page: &[u8]) -> bool {
    cipher.verify_page(page)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key() -> [u8; 32] {
        PageCipher::derive(b"demo-material", b"demo-salt-16byte", 1024).key
    }

    #[test]
    fn 正确密钥可认证并解密() {
        let cipher = PageCipher::from_key(key());
        let mut plain = vec![0u8; CIPHER_LEN];
        plain[..9].copy_from_slice(b"SQLite fo");
        let page = cipher.encrypt_page_for_fixture(&plain, [7u8; 16]);
        assert!(cipher.verify_page(&page));
        let decrypted = cipher.decrypt_page(&page).expect("解密");
        assert_eq!(&decrypted[..9], b"SQLite fo");
    }

    #[test]
    fn 错误密钥认证失败() {
        let good = PageCipher::from_key(key());
        let mut plain = vec![1u8; CIPHER_LEN];
        plain[0] = 42;
        let page = good.encrypt_page_for_fixture(&plain, [3u8; 16]);
        let bad = PageCipher::from_key([9u8; 32]);
        assert!(!bad.verify_page(&page));
        assert!(bad.decrypt_page(&page).is_none());
    }

    #[test]
    fn 页长度不对直接拒绝() {
        let cipher = PageCipher::from_key(key());
        assert!(!cipher.verify_page(&[0u8; 100]));
    }

    #[test]
    fn 派生密钥可重复且Debug不泄露() {
        let left = PageCipher::derive(b"m", b"s", 16);
        let right = PageCipher::derive(b"m", b"s", 16);
        assert_eq!(left.key, right.key);
        assert!(format!("{left:?}").contains("REDACTED_KEY"));
        let other = PageCipher::derive(b"m2", b"s", 16);
        assert_ne!(left.key, other.key);
    }
}
