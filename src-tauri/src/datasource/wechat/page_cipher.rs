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
/// WeChat 4.x 把 IV 放在密文之后、HMAC 放在页尾；这与旧夹具的
/// `[密文][HMAC][IV]` 排列不同，不能共用偏移量。
const WECHAT_IV_START: usize = CIPHER_LEN;
const WECHAT_MAC_START: usize = PAGE_SIZE - 64;
const WECHAT_MAC_END: usize = PAGE_SIZE;

/// 单页解密器。
#[derive(Clone)]
pub struct PageCipher {
    key: [u8; 32],
    mac_key: [u8; 32],
    layout: PageLayout,
}

#[derive(Clone, Copy)]
enum PageLayout {
    /// Existing synthetic fixtures used by the project before the 4.x port.
    Legacy,
    /// WeChat 4.x 4096/80 profile from local-chat-insights.
    Wechat4 { explicit_salt: bool },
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
        Self { key, mac_key: key, layout: PageLayout::Legacy }
    }

    /// 用现成 32 字节密钥构造（夹具测试用）。
    pub fn from_key(key: [u8; 32]) -> Self {
        Self { key, mac_key: key, layout: PageLayout::Legacy }
    }

    /// Construct the authenticated 4.x page profile used by the MIT
    /// local-chat-insights reader. `material` is an already-authorized 32-byte
    /// derived key or a 48-byte key+salt value; it is never discovered here.
    pub fn from_material(material: &[u8], first_page: &[u8]) -> Option<Self> {
        if !matches!(material.len(), 32 | 48) || first_page.len() < PAGE_SIZE { return None; }
        let explicit_salt = material.len() == 48;
        let mut key = [0u8; 32];
        key.copy_from_slice(&material[..32]);
        let salt_source: &[u8] = if explicit_salt { &material[32..] } else { &first_page[..16] };
        let salt: Vec<u8> = salt_source.iter().map(|byte| byte ^ 0x3a).collect();
        let mut mac_key = [0u8; 32];
        pbkdf2::pbkdf2_hmac::<Sha512>(&key, &salt, 2, &mut mac_key);
        Some(Self { key, mac_key, layout: PageLayout::Wechat4 { explicit_salt } })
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

    fn verify_wechat4_page(&self, page: &[u8], page_number: u32) -> bool {
        if page.len() != PAGE_SIZE { return false; }
        let mut mac = match HmacSha512::new_from_slice(&self.mac_key) { Ok(mac) => mac, Err(_) => return false };
        let start = if page_number == 1 { 16 } else { 0 };
        mac.update(&page[start..WECHAT_MAC_START]);
        mac.update(&page_number.to_le_bytes());
        let expected = mac.finalize().into_bytes();
        let mut diff = 0u8;
        for (left, right) in expected.iter().zip(&page[WECHAT_MAC_START..WECHAT_MAC_END]) {
            diff |= left ^ right;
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

    /// Decrypt one WeChat 4.x page, preserving the SQLite header and the
    /// reserved tail expected by the plain SQLite reader.
    pub fn decrypt_page_number(&self, page: &[u8], page_number: u32) -> Option<Vec<u8>> {
        let PageLayout::Wechat4 { explicit_salt } = self.layout else { return self.decrypt_page(page); };
        if page.len() != PAGE_SIZE { return None; }
        if page_number != 1 && page.iter().all(|byte| *byte == 0) { return Some(page.to_vec()); }
        if !self.verify_wechat4_page(page, page_number) { return None; }
        let iv = &page[WECHAT_IV_START..WECHAT_MAC_START];
        let body = decrypt_blocks(&self.key, iv, &page[if page_number == 1 { 16 } else { 0 }..4016])?;
        let mut result = Vec::with_capacity(PAGE_SIZE);
        if page_number == 1 {
            if explicit_salt { result.extend_from_slice(&page[..16]); }
            else { result.extend_from_slice(b"SQLite format 3\0"); }
        }
        result.extend_from_slice(&body);
        result.resize(PAGE_SIZE, 0);
        if page_number == 1
            && (&result[..16] != b"SQLite format 3\0"
                || &result[16..18] != &4096u16.to_be_bytes()
                || result[20] != 80)
        {
            return None;
        }
        Some(result)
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

/// 4.x variant: page number participates in HMAC and page 1 has a distinct
/// salt/header layout. The output is written only to the temporary target;
/// callers must still run SQLite quick_check before using it.
pub fn decrypt_database_with_material(material: &[u8], source: &std::path::Path, target: &std::path::Path) -> std::io::Result<(usize, bool)> {
    let bytes = std::fs::read(source)?;
    let first = bytes.get(..PAGE_SIZE).unwrap_or(&bytes);
    let Some(cipher) = PageCipher::from_material(material, first) else {
        return Ok((0, false));
    };
    let mut out = Vec::with_capacity(bytes.len());
    let mut pages = 0usize;
    let mut all_ok = true;
    for (index, page) in bytes.chunks(PAGE_SIZE).enumerate() {
        pages += 1;
        let page_number = (index + 1) as u32;
        match cipher.decrypt_page_number(page, page_number) {
            Some(plain) if page.len() == PAGE_SIZE => out.extend_from_slice(&plain),
            _ => { all_ok = false; out.extend_from_slice(page); }
        }
    }
    std::fs::write(target, &out)?;
    Ok((pages, all_ok))
}

/// 校验一页的 HMAC（供「正确/错误密钥」单测与诊断用）。
pub fn page_authentic(cipher: &PageCipher, page: &[u8]) -> bool {
    cipher.verify_page(page)
}

/// 仅供仓库内合成夹具生成器使用，不参与任何生产读取路径。
#[cfg(test)]
pub(crate) fn encrypt_database_for_fixture(material: &[u8], plain: &[u8]) -> Option<Vec<u8>> {
    if plain.len() < PAGE_SIZE || plain.len() % PAGE_SIZE != 0 { return None; }
    let salt = [0x55u8; 16];
    let seed = vec![salt[0]; PAGE_SIZE];
    let cipher = PageCipher::from_material(material, &seed)?;
    let mut encrypted = Vec::with_capacity(plain.len());
    for (index, source) in plain.chunks(PAGE_SIZE).enumerate() {
        let page_number = (index + 1) as u32;
        let start = if page_number == 1 { 16 } else { 0 };
        let iv = [page_number as u8; 16];
        let mut page = vec![0u8; PAGE_SIZE];
        if page_number == 1 { page[..16].copy_from_slice(&salt); }
        page[WECHAT_IV_START..WECHAT_MAC_START].copy_from_slice(&iv);
        let body = encrypt_blocks(&cipher.key, &iv, &source[start..CIPHER_LEN]);
        page[start..CIPHER_LEN].copy_from_slice(&body);
        let mut mac = HmacSha512::new_from_slice(&cipher.mac_key).ok()?;
        mac.update(&page[start..WECHAT_MAC_START]);
        mac.update(&page_number.to_le_bytes());
        page[WECHAT_MAC_START..].copy_from_slice(&mac.finalize().into_bytes());
        encrypted.extend_from_slice(&page);
    }
    Some(encrypted)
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

    fn encrypt_wechat4_page(cipher: &PageCipher, page_number: u32, plain: &[u8], salt: [u8; 16]) -> Vec<u8> {
        let start = if page_number == 1 { 16 } else { 0 };
        let mut page = vec![0u8; PAGE_SIZE];
        if page_number == 1 { page[..16].copy_from_slice(&salt); }
        let iv = [page_number as u8; 16];
        page[WECHAT_IV_START..WECHAT_MAC_START].copy_from_slice(&iv);
        let encrypted = encrypt_blocks(&cipher.key, &iv, &plain[start..CIPHER_LEN]);
        page[start..CIPHER_LEN].copy_from_slice(&encrypted);
        let mut mac = HmacSha512::new_from_slice(&cipher.mac_key).unwrap();
        mac.update(&page[start..WECHAT_MAC_START]);
        mac.update(&page_number.to_le_bytes());
        page[WECHAT_MAC_START..].copy_from_slice(&mac.finalize().into_bytes());
        page
    }

    #[test]
    fn 微信4x页布局使用页码认证且可还原SQLite头() {
        let material = [7u8; 32];
        let salt = [9u8; 16];
        let seed = vec![salt[0]; PAGE_SIZE];
        let cipher = PageCipher::from_material(&material, &seed).expect("构造4.x解密器");
        let mut first_plain = vec![0u8; PAGE_SIZE];
        first_plain[..16].copy_from_slice(b"SQLite format 3\0");
        first_plain[16..CIPHER_LEN].fill(0x31);
        first_plain[16..18].copy_from_slice(&4096u16.to_be_bytes());
        first_plain[20] = 80;
        let first = encrypt_wechat4_page(&cipher, 1, &first_plain, salt);
        let decoded = cipher.decrypt_page_number(&first, 1).expect("页1解密");
        assert_eq!(&decoded[..16], b"SQLite format 3\0");
        assert_eq!(&decoded[16..18], &4096u16.to_be_bytes());
        assert_eq!(decoded[18], 0x31);

        let mut second_plain = vec![0u8; PAGE_SIZE];
        second_plain[..CIPHER_LEN].fill(0x42);
        let second = encrypt_wechat4_page(&cipher, 2, &second_plain, [0; 16]);
        assert!(cipher.decrypt_page_number(&second, 2).is_some());
        let mut wrong_page = second.clone();
        wrong_page[WECHAT_MAC_START] ^= 1;
        assert!(cipher.decrypt_page_number(&wrong_page, 2).is_none());

        let mut plain_database = first_plain.clone();
        plain_database.extend_from_slice(&second_plain);
        let encrypted_database = encrypt_database_for_fixture(&material, &plain_database).unwrap();
        let dir = std::env::temp_dir().join(format!("wp-page-cipher-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("encrypted.db");
        let target = dir.join("plain.db");
        std::fs::write(&source, encrypted_database).unwrap();
        let (pages, authenticated) = decrypt_database_with_material(&material, &source, &target).unwrap();
        assert_eq!((pages, authenticated), (2, true));
        assert_eq!(std::fs::read(&target).unwrap(), plain_database);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
