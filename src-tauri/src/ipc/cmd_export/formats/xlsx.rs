//! Office Open XML。所有文本均为 inlineStr，不从聊天正文推测公式。
use super::*;
use zip::{write::SimpleFileOptions, ZipWriter};

const LABELS: [&str; 9] = [
    "时间",
    "发送人",
    "发送人 ID",
    "我发送的",
    "消息类型",
    "消息内容",
    "消息 ID",
    "回复消息 ID",
    "关联待办",
];
const START: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>"#;
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const SHEET: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const CONTENT: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml";

type Workbook<'a> = ZipWriter<BufWriter<&'a mut File>>;
fn start(zip: &mut Workbook<'_>, name: &str) -> AppResult<()> {
    zip.start_file(
        name,
        SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated),
    )
    .map_err(|_| invalid("无法创建 Excel 工作表，请检查目标磁盘。"))?;
    write!(zip, "{START}")?;
    Ok(())
}
fn row(zip: &mut Workbook<'_>, n: usize, indexes: &[usize], values: &[&str]) -> AppResult<()> {
    write!(zip, "<row r=\"{n}\">")?;
    for (offset, &i) in indexes.iter().enumerate() {
        let col = (b'A' + offset as u8) as char;
        let input = values[i];
        if input.encode_utf16().count() > 32767 {
            return Err(invalid(
                "单条消息超过 Excel 单元格长度限制，请改用 JSON 或文本。",
            ));
        }
        let clean:String=input.chars().filter(|c|matches!(c,'\t'|'\n'|'\r'|'\u{20}'..='\u{D7FF}'|'\u{E000}'..='\u{FFFD}'|'\u{10000}'..='\u{10FFFF}')).collect();
        write!(
            zip,
            r#"<c r="{col}{n}" t="inlineStr"><is><t xml:space="preserve">{}</t></is></c>"#,
            escaped(&clean)
        )?;
    }
    writeln!(zip, "</row>")?;
    Ok(())
}

pub(super) fn write(
    file: &mut File,
    options: &Options,
    rows: impl FnOnce(&mut Visit<'_>) -> AppResult<()>,
) -> AppResult<()> {
    let indices: Vec<_> = COLUMNS
        .iter()
        .enumerate()
        .filter_map(|(i, &col)| {
            let shown = if options.columns.is_empty() {
                matches!(col, "time" | "name" | "type" | "content")
            } else {
                options.columns.iter().any(|s| s == col)
            };
            (if col == "todos" {
                options.linked_todos
            } else {
                shown
            })
            .then_some(i)
        })
        .collect();
    if indices.is_empty() {
        return Err(invalid("请选择至少一个 Excel 列。"));
    }
    table(file, "聊天记录", &LABELS, indices, |visit| {
        rows(&mut |m| {
            visit(&[
                &m.time.get(..19).unwrap_or(&m.time).replace('T', " "),
                &m.name,
                &m.sender,
                if m.mine { "是" } else { "否" },
                type_name(m.kind),
                &m.content,
                &m.id,
                m.reply_to.as_deref().unwrap_or(""),
                &m.todos,
            ])
        })
    })
}

type RecordVisitor<'a> = dyn FnMut(&[&str]) -> AppResult<()> + 'a;

pub(in crate::ipc::cmd_export) fn table(
    file: &mut File,
    title: &str,
    labels: &[&str],
    indices: Vec<usize>,
    rows: impl FnOnce(&mut RecordVisitor<'_>) -> AppResult<()>,
) -> AppResult<()> {
    let mut zip = ZipWriter::new(BufWriter::new(file));
    start(&mut zip, "_rels/.rels")?;
    write!(
        zip,
        r#"<Relationships xmlns="{PKG}"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>"#
    )?;
    let mut sheets = 0;
    let mut n = 0;
    let open_sheet = |zip: &mut Workbook<'_>, number: usize| -> AppResult<()> {
        start(zip, &format!("xl/worksheets/sheet{number}.xml"))?;
        write!(
            zip,
            r#"<worksheet xmlns="{SHEET}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>"#
        )?;
        for (i, &field) in indices.iter().enumerate() {
            let col = i + 1;
            let width = [23, 20, 25, 12, 14, 72, 30, 30, 40][field];
            write!(
                zip,
                r#"<col min="{col}" max="{col}" width="{width}" customWidth="1"/>"#
            )?;
        }
        write!(zip, "</cols><sheetData>")?;
        row(zip, 1, &indices, labels)
    };
    let close_sheet = |zip: &mut Workbook<'_>, n: usize| -> AppResult<()> {
        let col = (b'A' + indices.len() as u8 - 1) as char;
        write!(
            zip,
            r#"</sheetData><autoFilter ref="A1:{col}{n}"/></worksheet>"#
        )?;
        Ok(())
    };
    rows(&mut |values| {
        if n == 1_048_576 {
            close_sheet(&mut zip, n)?;
            n = 0;
        }
        if n == 0 {
            sheets += 1;
            open_sheet(&mut zip, sheets)?;
            n = 1;
        }
        n += 1;
        row(&mut zip, n, &indices, values)
    })?;
    if sheets == 0 {
        sheets = 1;
        open_sheet(&mut zip, 1)?;
        n = 1;
    }
    close_sheet(&mut zip, n)?;

    start(&mut zip, "xl/workbook.xml")?;
    write!(zip, r#"<workbook xmlns="{SHEET}" xmlns:r="{REL}"><sheets>"#)?;
    for i in 1..=sheets {
        write!(
            zip,
            r#"<sheet name="{title}{i}" sheetId="{i}" r:id="rId{i}"/>"#
        )?;
    }
    write!(zip, "</sheets></workbook>")?;
    start(&mut zip, "xl/_rels/workbook.xml.rels")?;
    write!(zip, r#"<Relationships xmlns="{PKG}">"#)?;
    for i in 1..=sheets {
        write!(
            zip,
            r#"<Relationship Id="rId{i}" Type="{REL}/worksheet" Target="worksheets/sheet{i}.xml"/>"#
        )?;
    }
    write!(zip, "</Relationships>")?;
    start(&mut zip, "[Content_Types].xml")?;
    write!(
        zip,
        r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="{CONTENT}.sheet.main+xml"/>"#
    )?;
    for i in 1..=sheets {
        write!(
            zip,
            r#"<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="{CONTENT}.worksheet+xml"/>"#
        )?;
    }
    write!(zip, "</Types>")?;
    zip.finish()
        .map_err(|_| invalid("Excel 保存失败，请检查磁盘空间。"))?
        .flush()?;
    Ok(())
}
