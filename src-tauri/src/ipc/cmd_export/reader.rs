//! 聊天和个人档案共享的离线阅读页。所有锚点、样式、附件路径由导出器生成。
use super::{data::Identity, formats::escaped, AppResult};
use std::{
    collections::BTreeMap,
    hash::{BuildHasher, RandomState},
    io::Write,
};

#[derive(Default)]
pub(super) struct Reader {
    days: BTreeMap<String, usize>,
    portraits: BTreeMap<String, usize>,
    anchors: RandomState,
}

impl Reader {
    pub(super) fn start(
        &mut self,
        out: &mut impl Write,
        title: &str,
        media: bool,
        chat: Option<&Identity>,
    ) -> AppResult<()> {
        let label = escaped(title);
        let assets = match (media, chat.is_some_and(|c| !c.avatars.is_empty())) {
            (true, true) => "; img-src 'self' data:; media-src 'self'",
            (true, false) => "; img-src 'self'; media-src 'self'",
            (false, true) => "; img-src data:",
            (false, false) => "",
        };
        let css = include_str!("reader.css");
        writeln!(
            out,
            r##"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'{assets}"><title>{label}</title><style>{css}</style></head>
<body id="top"><header class="cover">"##
        )?;
        if let Some(identity) = chat {
            self.portrait(out, identity, &identity.group)?;
        }
        writeln!(
            out,
            r##"<div><small>WePulse · 离线阅读</small><h1>{label}</h1></div><a href="#dates">日期索引</a></header><main>"##
        )?;
        Ok(())
    }

    // 每个导出文件使用独立的页内锚点，避免在网页中暴露本机行号。
    pub(super) fn anchor(&self, id: &str) -> u64 {
        self.anchors.hash_one(id)
    }

    // 只在首次显示时写入已校验的图片。后续消息复用页内图像，避免大群导出按消息数复制头像。
    pub(super) fn portrait(
        &mut self,
        out: &mut impl Write,
        identity: &Identity,
        sender: &str,
    ) -> AppResult<()> {
        let Some(uri) = identity.avatars.get(sender) else {
            return Ok(());
        };
        write!(
            out,
            r#"<svg class="portrait" viewBox="0 0 40 40" aria-hidden="true">"#
        )?;
        if let Some(index) = self.portraits.get(sender) {
            write!(out, r##"<use href="#face-{index}"/>"##)?;
        } else {
            let index = self.portraits.len();
            self.portraits.insert(sender.to_owned(), index);
            write!(
                out,
                r#"<image id="face-{index}" width="40" height="40" preserveAspectRatio="xMidYMid slice" href="{uri}"/>"#
            )?;
        }
        write!(out, "</svg>")?;
        Ok(())
    }

    pub(super) fn day(&mut self, out: &mut impl Write, date: &str) -> AppResult<()> {
        let id = self.days.len();
        if !self.days.contains_key(date) {
            self.days.insert(date.to_owned(), id);
            writeln!(out, r#"<h2 id="day-{id}">{}</h2>"#, escaped(date))?;
        }
        Ok(())
    }

    pub(super) fn end(self, out: &mut impl Write, count: u64) -> AppResult<()> {
        writeln!(
            out,
            r##"</main><footer id="dates"><div><strong>日期索引</strong><a href="#top">回到顶部</a></div><p>{count} 条记录 · {} 天</p><nav aria-label="按日期跳转">"##,
            self.days.len()
        )?;
        for (day, id) in self.days {
            writeln!(out, r##"<a href="#day-{id}">{}</a>"##, escaped(&day))?;
        }
        writeln!(out, "</nav></footer></body></html>")?;
        Ok(())
    }
}

pub(super) fn attachments<'a>(
    out: &mut impl Write,
    files: impl Iterator<Item = (&'a str, &'a str, bool, &'a str)>,
) -> AppResult<()> {
    let mut files = files.peekable();
    while let Some((path, mime, live, text)) = files.next() {
        let live_clip = if live && mime.starts_with("image/") {
            files
                .next_if(|(_, mime, _, _)| mime.starts_with("video/"))
                .map(|f| f.0)
        } else {
            None
        };
        if let Some(clip) = live_clip {
            writeln!(
                out,
                r#"<figure><video controls muted playsinline preload="none" poster="{path}" src="{clip}" aria-label="播放实况照片"></video><figcaption>实况照片 · <a href="{path}">查看静图</a></figcaption></figure>"#
            )?;
        } else if mime.starts_with("image/") {
            writeln!(
                out,
                r#"<a class="photo" href="{path}"><img loading="lazy" alt="查看图片" src="{path}"></a>"#
            )?;
        } else if mime.starts_with("video/") {
            writeln!(
                out,
                r#"<video controls playsinline preload="none" src="{path}"></video>"#
            )?;
        } else if mime.starts_with("audio/") {
            writeln!(
                out,
                r#"<audio preload="none" controls src="{path}"></audio>"#
            )?;
        } else {
            writeln!(out, r#"<a download href="{path}">保存附件 {path}</a>"#)?;
        }
        if !text.is_empty() {
            writeln!(out, "<p>语音转写 · {}</p>", escaped(text))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offline_days_link_to_first_message_only_and_escape_titles() {
        let mut data = Vec::new();
        let mut page = Reader::default();
        page.start(&mut data, "示例 <script> & 标题", false, None)
            .unwrap();
        for day in ["2026-12-10", "2026-12-10", "2026-12-09"] {
            page.day(&mut data, day).unwrap();
        }
        page.end(&mut data, 3).unwrap();
        let html = String::from_utf8(data).unwrap();
        assert!(html.contains("示例 &lt;script&gt; &amp; 标题"));
        assert!(!html.contains("<script") && !html.contains("img-src"));
        assert_eq!(html.matches("<h2 id=").count(), 2);
        assert!(html.contains("3 条记录 · 2 天"));
        assert!(html.contains("href=\"#day-0\">2026-12-10</a>"));
        assert!(html.contains("href=\"#day-1\">2026-12-09</a>"));
    }

    #[test]
    fn live_pairs_use_one_player_preserving_plain_images_and_voice() {
        let mut out = Vec::new();
        attachments(
            &mut out,
            [
                ("media/1.png", "image/png", true, ""),
                ("media/1.mp4", "video/mp4", false, ""),
                ("media/2.png", "image/png", false, ""),
                ("media/2.mp4", "video/mp4", false, ""),
                ("media/3.png", "image/png", true, ""),
                ("media/3.wav", "audio/wav", false, "<校对>"),
            ]
            .into_iter(),
        )
        .unwrap();
        let html = String::from_utf8(out).unwrap();
        assert_eq!(html.matches("<video controls").count(), 2);
        assert_eq!(html.matches("poster=").count(), 1);
        assert_eq!(html.matches("<img ").count(), 2);
        assert!(html.contains("href=\"media/1.png\">查看静图"));
        assert!(html.contains("语音转写 · &lt;校对&gt;"));
    }
}
