//! 导出渲染层：wp_export 的 Markdown / HTML / CSV 三种格式生成。
//!
//! 独立成文件的职责边界：commands.rs 只做参数校验与编排，文本渲染在这里。
//! 安全注意：HTML 输出对所有文本字段做转义，防止聊天原文中夹带脚本标签注入。

use crate::models::{ExportedFile, ExportFormat, Priority, SearchHit, Todo};
use chrono::Local;

/// HTML 文本转义（防注入：聊天原文是不可信输入，导出后可能被浏览器打开）
fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// CSV 字段转义：含逗号/引号/换行时用双引号包裹，内部引号翻倍
fn escape_csv(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

fn priority_label(t: &Todo) -> &'static str {
    match t.priority {
        Priority::High => "高",
        Priority::Normal => "中",
        Priority::Low => "低",
    }
}

/// 导出文件名：固定前缀 + 时间戳，避免用户原名不可控字符（对齐文件安全规范）
fn build_filename(ext: &str) -> String {
    Local::now().format("WePulse导出_%Y%m%d_%H%M%S").to_string() + "." + ext
}

pub fn render(todos: &[Todo], hits: &[SearchHit], format: ExportFormat) -> ExportedFile {
    match format {
        ExportFormat::Markdown => ExportedFile {
            filename: build_filename("md"),
            content: render_markdown(todos, hits),
        },
        ExportFormat::Html => ExportedFile {
            filename: build_filename("html"),
            content: render_html(todos, hits),
        },
        ExportFormat::Csv => ExportedFile {
            filename: build_filename("csv"),
            content: render_csv(todos, hits),
        },
    }
}

fn render_markdown(todos: &[Todo], hits: &[SearchHit]) -> String {
    let mut out = String::from("# WePulse 导出片段\n\n");
    if !hits.is_empty() {
        out.push_str("## 聊天片段\n\n");
        for h in hits {
            out.push_str(&format!("- **{}**（{}，{}）：{}\n", h.sender, h.group, h.time, h.text));
        }
        out.push('\n');
    }
    if !todos.is_empty() {
        out.push_str("## 相关待办\n\n");
        for t in todos {
            let ddl = t.ddl.as_deref().unwrap_or("无");
            out.push_str(&format!(
                "- **{}** [{}] 优先级:{} 来源:{} DDL:{}\n  {}\n",
                t.title, t.status.status_display(), priority_label(t), t.source_group, ddl, t.detail
            ));
        }
    }
    out.push_str("\n> 导出自 WePulse 本地只读数据，可直接粘贴留档。\n");
    out
}

fn render_html(todos: &[Todo], hits: &[SearchHit]) -> String {
    let mut rows = String::new();
    for h in hits {
        rows.push_str(&format!(
            "<tr><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>\n",
            escape_html(&h.group), escape_html(&h.sender), escape_html(&h.time), escape_html(&h.text)
        ));
    }
    let mut todo_rows = String::new();
    for t in todos {
        todo_rows.push_str(&format!(
            "<tr><td>{}</td><td>{}</td><td>{}</td></tr>\n",
            escape_html(&t.title),
            t.status.status_display(),
            escape_html(&t.detail)
        ));
    }
    format!(
        "<!DOCTYPE html>\n<html lang=\"zh-CN\">\n<head>\n<meta charset=\"UTF-8\">\n<title>WePulse 导出片段</title>\n<style>body{{font-family:sans-serif;max-width:900px;margin:40px auto;color:#1f2937}}table{{border-collapse:collapse;width:100%}}td,th{{border:1px solid #d1d5db;padding:8px;text-align:left;font-size:14px}}</style>\n</head>\n<body>\n<h1>WePulse 导出片段</h1>\n<h2>聊天片段</h2>\n<table><tr><th>群聊</th><th>发言人</th><th>时间</th><th>内容</th></tr>\n{rows}</table>\n<h2>相关待办</h2>\n<table><tr><th>标题</th><th>状态</th><th>详情</th></tr>\n{todo_rows}</table>\n<p>导出自 WePulse 本地只读数据。</p>\n</body>\n</html>\n"
    )
}

fn render_csv(todos: &[Todo], hits: &[SearchHit]) -> String {
    let mut out = String::from("类型,群聊,发言人,时间,状态,内容\n");
    for h in hits {
        out.push_str(&format!(
            "聊天片段,{},{},{},{},{}\n",
            escape_csv(&h.group), escape_csv(&h.sender), escape_csv(&h.time), "", escape_csv(&h.text)
        ));
    }
    for t in todos {
        out.push_str(&format!(
            "待办,{},{},{},{},{}\n",
            escape_csv(&t.source_group),
            escape_csv(&t.source_sender),
            t.ddl.as_deref().unwrap_or(""),
            t.status.status_display(),
            escape_csv(&format!("{}：{}", t.title, t.detail))
        ));
    }
    out
}
