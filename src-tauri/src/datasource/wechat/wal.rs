//! WAL 解析：帧校验与提交边界（移植群迹 `wal_frames`）。
//!
//! SQLite WAL 结构：32 字节头 + N × (24 字节帧头 + pageSize 页)；
//! 帧头含 `salt1/salt2` 与两段校验和，累计校验和覆盖帧头前 8 字节 + 页内容。
//! 只有**最后一个 commit 帧之前**的帧才是已提交内容。

/// WAL 头长度。
pub const WAL_HEADER_SIZE: usize = 32;
/// 帧头长度。
pub const FRAME_HEADER_SIZE: usize = 24;
/// 一个 commit 帧的标记。
pub const FRAME_COMMIT: u32 = 1;

/// 一个已解析的帧。
#[derive(Debug, Clone)]
pub struct WalFrame {
    pub page_no: u32,
    /// SQLite WAL 帧头的数据库页数；非提交帧为 0。
    pub commit_page_count: u32,
    pub page: Vec<u8>,
    pub commit: bool,
    pub valid_checksum: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DecodeError {
    IncompleteHeader,
    UnsupportedHeader,
    HeaderChecksum,
    StaleSalt,
    InvalidPageNumber,
    ChecksumMismatch,
    DecodeFailed,
}

/// 已通过 SQLite WAL 链校验、并截到最后一个提交帧的结果。
#[derive(Debug, Clone)]
pub struct ParsedWal {
    pub frames: Vec<WalFrame>,
    pub commit_page_count: Option<u32>,
}

/// 校验和形态（两种历史写法，任一匹配即认为可用）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChecksumForm {
    /// 从 0 起算（原生 SQLite）
    ZeroSeeded,
    /// 以 WAL 头里的 salt 作为初值（部分上游实现）
    SaltSeeded,
}

fn read_u32(bytes: &[u8], offset: usize) -> u32 {
    u32::from_be_bytes([bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]])
}

/// SQLite 累计校验和：按 8 字节块推进。
fn checksum(data: &[u8], seed: (u32, u32), big_endian: bool) -> (u32, u32) {
    let mut s0 = seed.0;
    let mut s1 = seed.1;
    let mut index = 0;
    while index + 8 <= data.len() {
        let (x0, x1) = if big_endian {
            (read_u32(data, index), read_u32(data, index + 4))
        } else {
            (
                u32::from_le_bytes([data[index], data[index + 1], data[index + 2], data[index + 3]]),
                u32::from_le_bytes([data[index + 4], data[index + 5], data[index + 6], data[index + 7]]),
            )
        };
        s0 = s0.wrapping_add(x0).wrapping_add(s1);
        s1 = s1.wrapping_add(x1).wrapping_add(s0);
        index += 8;
    }
    (s0, s1)
}

/// 解析 WAL 字节流，返回全部帧（含未提交帧，调用方按 `commit` 边界截断）。
pub fn parse(bytes: &[u8]) -> Vec<WalFrame> {
    let mut frames = Vec::new();
    if bytes.len() < WAL_HEADER_SIZE + FRAME_HEADER_SIZE {
        return frames;
    }
    let page_size = read_u32(bytes, 8) as usize;
    if page_size == 0 || page_size > 65_536 {
        return frames;
    }
    let salt = (read_u32(bytes, 16), read_u32(bytes, 20));

    let mut offset = WAL_HEADER_SIZE;
    let mut running = (0u32, 0u32);
    while offset + FRAME_HEADER_SIZE + page_size <= bytes.len() {
        let header = &bytes[offset..offset + FRAME_HEADER_SIZE];
        let page_no = read_u32(header, 0);
        let commit_flag = read_u32(header, 4);
        let stored = (read_u32(header, 16), read_u32(header, 20));
        let page = bytes[offset + FRAME_HEADER_SIZE..offset + FRAME_HEADER_SIZE + page_size].to_vec();

        // 校验：帧头前 8 字节 + 页内容，累计推进
        let mut covered = Vec::with_capacity(8 + page_size);
        covered.extend_from_slice(&header[..8]);
        covered.extend_from_slice(&page);

        let (s0, s1) = checksum(&covered, running, true);
        let valid = (s0, s1) == stored || {
            let (t0, t1) = checksum(&covered, salt, true);
            (t0, t1) == stored
        };

        frames.push(WalFrame {
            page_no,
            commit_page_count: commit_flag,
            page,
            commit: commit_flag == FRAME_COMMIT,
            valid_checksum: valid,
        });
        running = (s0, s1);
        offset += FRAME_HEADER_SIZE + page_size;
    }
    frames
}

/// 按群迹 `wal_frames` 的口径校验 WAL。
///
/// SQLite/微信变体可能对密文页或解密页做累计校验和，因此第一次帧会
/// 自动选择校验对象，后续帧必须保持同一形式。返回值只包含最后一个
/// 提交帧之前的内容；尾部不完整帧会被忽略，但已损坏的完整帧会拒绝。
pub fn parse_with_decoder<F>(bytes: &[u8], page_size: usize, mut decode: F) -> Result<ParsedWal, DecodeError>
where
    F: FnMut(&[u8], u32) -> Option<Vec<u8>>,
{
    if bytes.is_empty() { return Ok(ParsedWal { frames: Vec::new(), commit_page_count: None }); }
    if bytes.len() < WAL_HEADER_SIZE { return Err(DecodeError::IncompleteHeader); }
    let header = &bytes[..WAL_HEADER_SIZE];
    let magic = read_u32(header, 0);
    let version = read_u32(header, 4);
    let stored_page_size = read_u32(header, 8) as usize;
    if !matches!(magic, 0x377f0682 | 0x377f0683)
        || version != 3_007_000
        || stored_page_size != page_size
    {
        return Err(DecodeError::UnsupportedHeader);
    }
    let big_endian = magic == 0x377f0683;
    let header_state = checksum(&header[..24], (0, 0), big_endian);
    let header_stored = (read_u32(header, 24), read_u32(header, 28));
    if header_state != header_stored { return Err(DecodeError::HeaderChecksum); }
    let salts = &header[16..24];
    let mut state = header_state;
    let mut form = None;
    let mut frames = Vec::new();
    let frame_size = FRAME_HEADER_SIZE + page_size;
    let mut offset = WAL_HEADER_SIZE;
    while offset < bytes.len() {
        if offset + frame_size > bytes.len() { break; }
        let frame_header = &bytes[offset..offset + FRAME_HEADER_SIZE];
        let page = &bytes[offset + FRAME_HEADER_SIZE..offset + frame_size];
        // SQLite WAL 在 checkpoint 后会复用文件：新运行时 salt 改变，旧运行遗留的
        // 尾部帧不属于当前日志。遇到首个 salt 不匹配的帧即视为日志结束，而不是损坏。
        if &frame_header[8..16] != salts { break; }
        let page_no = read_u32(frame_header, 0);
        let npage = read_u32(frame_header, 4);
        if page_no == 0 { return Err(DecodeError::InvalidPageNumber); }
        let seed = checksum(&frame_header[..8], state, big_endian);
        let stored = (read_u32(frame_header, 16), read_u32(frame_header, 20));
        let encoded = checksum(page, seed, big_endian);
        let decoded = if encoded == stored {
            None
        } else {
            Some(decode(page, page_no).ok_or(DecodeError::DecodeFailed)?)
        };
        let candidate = if let Some(decoded) = decoded.as_deref() {
            let checked = checksum(decoded, seed, big_endian);
            if checked != stored { return Err(DecodeError::ChecksumMismatch); }
            if form == Some(false) { return Err(DecodeError::ChecksumMismatch); }
            form = Some(true);
            checked
        } else {
            if form == Some(true) { return Err(DecodeError::ChecksumMismatch); }
            form = Some(false);
            encoded
        };
        frames.push(WalFrame {
            page_no,
            commit_page_count: npage,
            page: page.to_vec(),
            commit: npage != 0,
            valid_checksum: true,
        });
        state = candidate;
        // Keep parsing later complete frames; the caller uses the latest
        // commit boundary after the chain has been validated.
        offset += frame_size;
    }
    let Some(last_commit) = frames.iter().rposition(|frame| frame.commit) else {
        return Ok(ParsedWal { frames: Vec::new(), commit_page_count: None });
    };
    let commit_page_count = frames[last_commit].commit_page_count;
    frames.truncate(last_commit + 1);
    Ok(ParsedWal { frames, commit_page_count: Some(commit_page_count) })
}

/// 只取「最后一个 commit 帧及之前」的已提交页（按 page_no 去重，后者覆盖前者）。
pub fn committed_pages(bytes: &[u8]) -> Vec<(u32, Vec<u8>)> {
    let frames = parse(bytes);
    let last_commit = frames.iter().rposition(|frame| frame.commit);
    let Some(last_commit) = last_commit else {
        return Vec::new();
    };
    let mut pages: std::collections::BTreeMap<u32, Vec<u8>> = std::collections::BTreeMap::new();
    for frame in frames.iter().take(last_commit + 1) {
        if !frame.valid_checksum {
            // 坏帧之后的内容不可信，直接停在这里
            break;
        }
        pages.insert(frame.page_no, frame.page.clone());
    }
    pages.into_iter().collect()
}

/// 判定校验和形态（诊断用）。
pub fn checksum_form(bytes: &[u8]) -> ChecksumForm {
    let frames = parse(bytes);
    if frames.iter().all(|frame| frame.valid_checksum) {
        ChecksumForm::ZeroSeeded
    } else {
        ChecksumForm::SaltSeeded
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_wal(page_size: usize, pages: &[u32], commit_pages: &[u32]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut header = [0u8; WAL_HEADER_SIZE];
        header[0..4].copy_from_slice(&0x377f0682u32.to_be_bytes());
        header[8..12].copy_from_slice(&(page_size as u32).to_be_bytes());
        header[16..20].copy_from_slice(&7u32.to_be_bytes());
        header[20..24].copy_from_slice(&9u32.to_be_bytes());
        out.extend_from_slice(&header);

        let mut running = (0u32, 0u32);
        for (index, page_no) in pages.iter().enumerate() {
            let page: Vec<u8> = (0..page_size).map(|offset| (offset as u8).wrapping_add(*page_no as u8)).collect();
            let mut frame = vec![0u8; FRAME_HEADER_SIZE];
            frame[0..4].copy_from_slice(&page_no.to_be_bytes());
            let commit = if commit_pages.contains(page_no) { FRAME_COMMIT } else { 0 };
            frame[4..8].copy_from_slice(&commit.to_be_bytes());

            let mut covered = Vec::new();
            covered.extend_from_slice(&frame[..8]);
            covered.extend_from_slice(&page);
            let (s0, s1) = checksum(&covered, running, true);
            frame[16..20].copy_from_slice(&s0.to_be_bytes());
            frame[20..24].copy_from_slice(&s1.to_be_bytes());
            running = (s0, s1);

            out.extend_from_slice(&frame);
            out.extend_from_slice(&page);
            let _ = index;
        }
        out
    }

    #[test]
    fn 只取最后一个提交帧之前的内容() {
        let wal = build_wal(512, &[1, 2, 3, 4], &[2]);
        let pages = committed_pages(&wal);
        // 提交边界在 page 2：page 3、4 属于未提交事务，必须丢弃
        assert_eq!(pages.iter().map(|(no, _)| *no).collect::<Vec<_>>(), vec![1, 2]);
        assert_eq!(checksum_form(&wal), ChecksumForm::ZeroSeeded);
    }

    #[test]
    fn 坏校验和的帧之后全部丢弃() {
        let mut wal = build_wal(512, &[1, 2, 3], &[3]);
        // 破坏第 2 帧的页内容
        let second_page_offset = WAL_HEADER_SIZE + FRAME_HEADER_SIZE + 512 + FRAME_HEADER_SIZE + 10;
        wal[second_page_offset] ^= 0xFF;
        let pages = committed_pages(&wal);
        assert_eq!(pages.len(), 1);
        assert_eq!(pages[0].0, 1);
    }

    #[test]
    fn 空输入不panic() {
        assert!(parse(&[]).is_empty());
        assert!(committed_pages(&[0u8; 8]).is_empty());
    }

    #[test]
    fn 旧salt残留帧视为日志结束() {
        let page_size = 512usize;
        let mut header = [0u8; WAL_HEADER_SIZE];
        header[0..4].copy_from_slice(&0x377f0682u32.to_be_bytes());
        header[4..8].copy_from_slice(&3_007_000u32.to_be_bytes());
        header[8..12].copy_from_slice(&(page_size as u32).to_be_bytes());
        header[16..20].copy_from_slice(&7u32.to_be_bytes());
        header[20..24].copy_from_slice(&9u32.to_be_bytes());
        let header_sum = checksum(&header[..24], (0, 0), false);
        header[24..28].copy_from_slice(&header_sum.0.to_be_bytes());
        header[28..32].copy_from_slice(&header_sum.1.to_be_bytes());
        let mut state = header_sum;
        let mut wal = header.to_vec();
        for (page_no, commit) in [(1u32, 0u32), (2u32, 2u32), (3u32, 0u32)] {
            let page = vec![page_no as u8; page_size];
            let mut frame = [0u8; FRAME_HEADER_SIZE];
            frame[0..4].copy_from_slice(&page_no.to_be_bytes());
            frame[4..8].copy_from_slice(&commit.to_be_bytes());
            frame[8..16].copy_from_slice(&header[16..24]);
            let seed = checksum(&frame[..8], state, false);
            let sum = checksum(&page, seed, false);
            frame[16..20].copy_from_slice(&sum.0.to_be_bytes());
            frame[20..24].copy_from_slice(&sum.1.to_be_bytes());
            state = sum;
            wal.extend_from_slice(&frame);
            wal.extend_from_slice(&page);
        }
        let last_frame = WAL_HEADER_SIZE + 2 * (FRAME_HEADER_SIZE + page_size);
        wal[last_frame + 8] ^= 0xff;
        let parsed = parse_with_decoder(&wal, page_size, |_, _| None).expect("旧尾部不应让整个WAL失败");
        assert_eq!(parsed.commit_page_count, Some(2));
        assert_eq!(parsed.frames.len(), 2);
    }

    #[test]
    fn 微信4x加密页按解密后的内容校验并截到提交边界() {
        let page_size = 4096usize;
        let salt = [7u8, 0, 0, 0, 9, 0, 0, 0];
        let mut header = [0u8; WAL_HEADER_SIZE];
        header[0..4].copy_from_slice(&0x377f0682u32.to_be_bytes());
        header[4..8].copy_from_slice(&3_007_000u32.to_be_bytes());
        header[8..12].copy_from_slice(&(page_size as u32).to_be_bytes());
        header[16..24].copy_from_slice(&salt);
        let header_sum = checksum(&header[..24], (0, 0), false);
        header[24..28].copy_from_slice(&header_sum.0.to_be_bytes());
        header[28..32].copy_from_slice(&header_sum.1.to_be_bytes());

        let decode = |raw: &[u8], _page_no: u32| Some(raw.iter().map(|byte| byte ^ 0xaa).collect::<Vec<_>>());
        let mut state = header_sum;
        let mut wal = header.to_vec();
        for (page_no, commit) in [(1u32, 0u32), (2u32, 2u32)] {
            let raw = vec![page_no as u8; page_size];
            let decoded: Vec<u8> = raw.iter().map(|byte| byte ^ 0xaa).collect();
            let mut frame = [0u8; FRAME_HEADER_SIZE];
            frame[0..4].copy_from_slice(&page_no.to_be_bytes());
            frame[4..8].copy_from_slice(&commit.to_be_bytes());
            frame[8..16].copy_from_slice(&salt);
            let seed = checksum(&frame[..8], state, false);
            let frame_sum = checksum(&decoded, seed, false);
            frame[16..20].copy_from_slice(&frame_sum.0.to_be_bytes());
            frame[20..24].copy_from_slice(&frame_sum.1.to_be_bytes());
            state = frame_sum;
            wal.extend_from_slice(&frame);
            wal.extend_from_slice(&raw);
        }

        let parsed = parse_with_decoder(&wal, page_size, decode).expect("WAL校验");
        assert_eq!(parsed.commit_page_count, Some(2));
        assert_eq!(parsed.frames.len(), 2);
        assert!(parsed.frames.iter().all(|frame| frame.valid_checksum));
    }
}
