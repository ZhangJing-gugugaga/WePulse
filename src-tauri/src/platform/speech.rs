//! Windows SAPI 的进程内听写。输入固定为 16 kHz 单声道有符号 PCM，
//! 在创建识别上下文前指定内存流，不使用麦克风、共享识别器或网络服务。
use std::time::{Duration, Instant};
use windows::{
    core::{IUnknown, Interface, GUID, PCWSTR, PWSTR},
    Win32::{
        Media::{Audio::WAVEFORMATEX, Speech::*},
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_MULTITHREADED,
        },
        UI::Shell::SHCreateMemStream,
    },
};

#[link(name = "sapi", kind = "static", modifiers = "-bundle")]
extern "C" {
    static SPDFID_WaveFormatEx: GUID;
}

pub fn recognize(pcm: &[u8], cancelled: impl Fn() -> bool) -> windows::core::Result<String> {
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }
    // 只监听识别结果和文件结束。SAPI 要求同时设置 SPFEI_FLAGCHECK 两个位。
    let interest = (1u64 << SPEI_RECOGNITION.0)
        | (1u64 << SPEI_END_SR_STREAM.0)
        | (1u64 << SPEI_RESERVED1.0)
        | (1u64 << SPEI_RESERVED2.0);
    let format = WAVEFORMATEX {
        wFormatTag: 1,
        nChannels: 1,
        nSamplesPerSec: 16000,
        nAvgBytesPerSec: 32000,
        nBlockAlign: 2,
        wBitsPerSample: 16,
        cbSize: 0,
    };
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        let _apartment = Apartment;
        let stream: ISpStream = CoCreateInstance(&SpStream, None, CLSCTX_INPROC_SERVER)?;
        let memory = SHCreateMemStream(Some(pcm)).ok_or_else(windows::core::Error::from_thread)?;
        stream.SetBaseStream(&memory, &raw const SPDFID_WaveFormatEx, &format)?;
        let recognizer: ISpRecognizer =
            CoCreateInstance(&SpInprocRecognizer, None, CLSCTX_INPROC_SERVER)?;
        recognizer.SetInput(&stream, false)?;
        let context = recognizer.CreateRecoContext()?;
        context.SetNotifyWin32Event()?;
        context.SetInterest(interest, interest)?;
        let grammar = context.CreateGrammar(1)?;
        grammar.LoadDictation(PCWSTR::null(), SPLO_STATIC)?;
        grammar.SetDictationState(SPRS_ACTIVE)?;
        recognizer.SetRecoState(SPRST_ACTIVE)?;
        let mut phrases = Vec::new();
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(90) && !cancelled() {
            context.WaitForNotifyEvent(200)?;
            loop {
                let mut event = SPEVENT::default();
                let mut count = 0;
                context.GetEvents(1, &mut event, &mut count)?;
                if count == 0 {
                    break;
                }
                let id = event._bitfield & 0xffff;
                if id == SPEI_END_SR_STREAM.0 {
                    return Ok(phrases.join(" "));
                }
                if id == SPEI_RECOGNITION.0
                    && event._bitfield >> 16 == SPET_LPARAM_IS_OBJECT.0
                    && event.lParam.0 != 0
                {
                    // GetEvents 转移一次 COM 引用。from_raw 接管它，离开本轮时释放。
                    let object = IUnknown::from_raw(event.lParam.0 as *mut _);
                    let result: ISpRecoResult = object.cast()?;
                    let mut text = PWSTR::null();
                    result.GetText(0, u32::MAX, true, &mut text, None)?;
                    if !text.is_null() {
                        let value = text.to_string();
                        CoTaskMemFree(Some(text.0.cast()));
                        if let Ok(s) = value {
                            phrases.push(s);
                        }
                    }
                }
            }
        }
        Err(windows::core::Error::new(
            windows::Win32::Foundation::E_ABORT,
            "听写已取消或超时",
        ))
    }
}
