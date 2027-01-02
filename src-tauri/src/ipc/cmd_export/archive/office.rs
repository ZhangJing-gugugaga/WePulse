//! 只识别文档包类型。正文不解包、不渲染，也不请求文档中的链接。
use quick_xml::{events::Event, Reader};
use std::io::{Cursor, Read};
use zip::ZipArchive;

const FORMATS: [(&str, &str, &str); 3] = [
    (
        "docx",
        "word/document.xml",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ),
    (
        "xlsx",
        "xl/workbook.xml",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ),
    (
        "pptx",
        "ppt/presentation.xml",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ),
];

pub(super) fn extension(mime: &str) -> Option<&'static str> {
    FORMATS.iter().find(|f| f.2 == mime).map(|f| f.0)
}

pub(super) fn identify(ext: &str, bytes: &[u8]) -> Option<&'static str> {
    let (_, main, mime) = FORMATS
        .into_iter()
        .find(|f| ext.eq_ignore_ascii_case(f.0))?;
    let mut zip = ZipArchive::new(Cursor::new(bytes)).ok()?;
    if zip.offset() != 0 || zip.len() > 4096 || zip.decompressed_size()? > 256 * 1024 * 1024 {
        return None;
    }
    for i in 0..zip.len() {
        let file = zip.by_index_raw(i).ok()?;
        let name = file.name().to_ascii_lowercase();
        if file.encrypted()
            || file.is_symlink()
            || file.enclosed_name().is_none()
            || name.contains("vbaproject")
            || name.contains("/macrosheets/")
            || name.contains("/embeddings/")
            || name.contains("/activex/")
        {
            return None;
        }
    }
    for name in [main, "_rels/.rels"] {
        let file = zip.by_name(name).ok()?;
        if !file.is_file() || file.size() == 0 {
            return None;
        }
    }
    // 只读取类型清单，限制嵌套 ZIP 解压量，包括声明长度不可信的情况。
    let limit = (512 * 1024).min(bytes.len() * 16);
    let mut xml = Vec::new();
    zip.by_name("[Content_Types].xml")
        .ok()?
        .take(limit as u64 + 1)
        .read_to_end(&mut xml)
        .ok()?;
    if xml.len() > limit {
        return None;
    }
    let part = format!("/{main}");
    let expected = format!("{mime}.main+xml");
    let mut reader = Reader::from_reader(xml.as_slice());
    let mut found = false;
    loop {
        match reader.read_event().ok()? {
            Event::Start(e) | Event::Empty(e) => {
                if let Some(ty) = e.try_get_attribute("ContentType").ok()? {
                    let ty = ty.value;
                    let lower = ty.to_ascii_lowercase();
                    if lower.contains("macro") || lower.contains("vbaproject") {
                        return None;
                    }
                    if e.local_name().as_ref() == "Override"
                        && e.try_get_attribute("PartName").ok()??.value == part
                    {
                        if found || ty != expected {
                            return None;
                        }
                        found = true;
                    }
                }
            }
            Event::DocType(_) => return None,
            Event::Eof => return found.then_some(mime),
            _ => {}
        }
    }
}
