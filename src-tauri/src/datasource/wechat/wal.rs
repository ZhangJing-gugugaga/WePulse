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
    pub page: Vec<u8>,
    pub commit: bool,
    pub valid_checksum: bool,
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
            page,
            commit: commit_flag == FRAME_COMMIT,
            valid_checksum: valid,
        });
        running = (s0, s1);
        offset += FRAME_HEADER_SIZE + page_size;
    }
    frames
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
}
