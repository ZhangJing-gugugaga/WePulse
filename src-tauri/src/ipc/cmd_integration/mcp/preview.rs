//! 仅在客户端主动请求本机媒体时附图。不访问远程地址，不写入永久明文目录。
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use windows::{
    Graphics::Imaging::{
        BitmapAlphaMode, BitmapDecoder, BitmapEncoder, BitmapPixelFormat, BitmapTransform,
        ColorManagementMode, ExifOrientationMode,
    },
    Storage::Streams::{DataReader, DataWriter, InMemoryRandomAccessStream},
};

const LIMIT: usize = 15 * 1024 * 1024 / 4;
const COUNT: usize = 4;
// 限制多个客户端同时处理高像素原图造成的内存峰值。
static RESIZING: Mutex<()> = Mutex::new(());

pub(in crate::ipc) fn decoder(bytes: &[u8]) -> windows::core::Result<BitmapDecoder> {
    let input = InMemoryRandomAccessStream::new()?;
    let writer = DataWriter::CreateDataWriter(&input)?;
    writer.WriteBytes(bytes)?;
    writer.StoreAsync()?.join()?;
    writer.DetachStream()?;
    input.Seek(0)?;
    BitmapDecoder::CreateAsync(&input)?.join()
}

fn read_stream(
    output: &InMemoryRandomAccessStream,
    limit: usize,
) -> windows::core::Result<Vec<u8>> {
    let len = output.Size()?;
    if len == 0 || len > limit as u64 {
        return Err(windows::core::Error::from(
            windows::Win32::Foundation::E_INVALIDARG,
        ));
    }
    let reader = DataReader::CreateDataReader(&output.GetInputStreamAt(0)?)?;
    reader.LoadAsync(len as u32)?.join()?;
    let mut result = vec![0; len as usize];
    reader.ReadBytes(&mut result)?;
    Ok(result)
}

fn jpeg(bytes: &[u8]) -> windows::core::Result<Vec<u8>> {
    let decoder = decoder(bytes)?;
    let (w, h) = (decoder.PixelWidth()?, decoder.PixelHeight()?);
    if w == 0 || h == 0 || w.saturating_mul(h) > 48_000_000 || w.max(h) > 32768 {
        return Err(windows::core::Error::from(
            windows::Win32::Foundation::E_INVALIDARG,
        ));
    }
    let transform = BitmapTransform::new()?;
    if w.max(h) > 2048 {
        transform.SetScaledWidth((w * 2048 / w.max(h)).max(1))?;
        transform.SetScaledHeight((h * 2048 / w.max(h)).max(1))?;
    }
    let bitmap = decoder
        .GetSoftwareBitmapTransformedAsync(
            BitmapPixelFormat::Bgra8,
            BitmapAlphaMode::Ignore,
            &transform,
            ExifOrientationMode::RespectExifOrientation,
            ColorManagementMode::DoNotColorManage,
        )?
        .join()?;
    let output = InMemoryRandomAccessStream::new()?;
    let encoder = BitmapEncoder::CreateAsync(BitmapEncoder::JpegEncoderId()?, &output)?.join()?;
    encoder.SetSoftwareBitmap(&bitmap)?;
    encoder.FlushAsync()?.join()?;
    read_stream(&output, LIMIT)
}

fn image(state: &AppState, api: &Service, id: &str, expected: &str) -> Result<Value, &'static str> {
    let (mime, bytes) = archive::attachment(state, api, id).map_err(|_| "unavailable")?;
    if mime != expected || crate::ipc::cmd_export::archive::media_type(&bytes) != Some(expected) {
        return Err("format_mismatch");
    }
    let (mime, bytes) = if bytes.len() > LIMIT {
        let _guard = RESIZING.try_lock().map_err(|_| "busy")?;
        (
            "image/jpeg".to_owned(),
            jpeg(&bytes).map_err(|_| "resize_failed")?,
        )
    } else {
        (mime, bytes)
    };
    let mut block = json!({"type":"image","mimeType":mime});
    block["data"] = Value::String(STANDARD.encode(bytes));
    Ok(block)
}

pub(super) fn attach(state: &AppState, api: &Service, data: &mut Value) -> Vec<Value> {
    let mut blocks = Vec::new();
    let mut skipped = Vec::new();
    let prefix = format!("{}/api/v1/media/", api.origin());
    let files = data
        .get("media")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_else(|| std::slice::from_ref(data));
    for (idx, file) in files.iter().enumerate() {
        let Some(mime @ ("image/png" | "image/jpeg" | "image/gif" | "image/webp")) =
            file["type"].as_str()
        else {
            continue;
        };
        let Some(id) = file["url"].as_str().and_then(|s| s.strip_prefix(&prefix)) else {
            continue;
        };
        let result = if blocks.len() >= COUNT {
            Err("image_limit")
        } else {
            image(state, api, id, mime)
        };
        match result {
            Ok(block) => blocks.push(block),
            Err(reason) => {
                let index = file.get("idx").cloned().unwrap_or_else(|| json!(idx));
                skipped.push(json!({"idx":index,"reason":reason}));
            }
        }
    }
    if !skipped.is_empty() {
        data["not_inlined"] = Value::Array(skipped);
    }
    blocks
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ipc::cmd_integration::tests::sample;

    // 用系统编码器生成一张真实 PNG，检查返回的 JPEG 比例与上限。
    #[test]
    fn scales_large_image_and_caps_inline_count() -> windows::core::Result<()> {
        let output = InMemoryRandomAccessStream::new()?;
        let encoder =
            BitmapEncoder::CreateAsync(BitmapEncoder::PngEncoderId()?, &output)?.join()?;
        let (w, h) = (2560u32, 640u32);
        let mut seed = 1u32;
        let mut pixels = Vec::with_capacity((4 * w * h) as usize);
        for _ in 0..w * h {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            pixels.extend_from_slice(&(seed | 0xff000000).to_le_bytes());
        }
        encoder.SetPixelData(
            BitmapPixelFormat::Bgra8,
            BitmapAlphaMode::Straight,
            w,
            h,
            96.0,
            96.0,
            &pixels,
        )?;
        encoder.FlushAsync()?.join()?;
        let png = read_stream(&output, 8 * 1024 * 1024)?;
        assert!(png.len() > LIMIT);
        let (state, mut api) = sample();
        let handle = Uuid::new_v4().to_string();
        state.db.with(|db|{
            db.execute("INSERT INTO library_avatar VALUES('acct','a@chatroom','a@chatroom',?1,'image/png',?2)",rusqlite::params![handle,png])?;
            Ok(())
        }).unwrap();
        let mut file = json!({"type":"image/png","url":archive::avatar_url(&api,&handle)});
        assert!(attach(&state, &api, &mut file).is_empty());
        assert_eq!(file["not_inlined"][0]["reason"], "unavailable");
        file.as_object_mut().unwrap().remove("not_inlined");
        api.chat_media = true;
        let block = attach(&state, &api, &mut file).pop().unwrap();
        assert_eq!(block["mimeType"], "image/jpeg");
        let resized = STANDARD.decode(block["data"].as_str().unwrap()).unwrap();
        assert!(resized.len() <= LIMIT);
        let decoder = decoder(&resized)?;
        assert_eq!((decoder.PixelWidth()?, decoder.PixelHeight()?), (2048, 512));
        state.db.with(|db|{
            db.execute("UPDATE library_avatar SET content=?1",[STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=").unwrap()])?;
            Ok(())
        }).unwrap();
        let mut list = json!({"media":vec![file;5]});
        assert_eq!(attach(&state, &api, &mut list).len(), 4);
        assert_eq!(
            list["not_inlined"],
            json!([{"idx":4,"reason":"image_limit"}])
        );
        Ok(())
    }
}
