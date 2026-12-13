//! Opt-in Windows metadata probe. No database opens, message reads or model requests.
use wepulse_lib::datasource::{wechat::{probe, WeChatSource}, MessageSource};

#[test]
#[ignore = "仅在获准的 Windows 环境核对进程、版本和目录状态"]
fn client_metadata_only() {
    let probe = probe::detect();
    let verified = probe.account_verified();
    let source = WeChatSource::with_probe(probe.clone(), std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()));
    let status = source.detect();
    eprintln!(
        "installed={} running={:?} version={:?} storage={} candidates={} verified={} available={} reason={:?}",
        probe.install_root.is_some() || probe.client_running == Some(true),
        probe.client_running,
        status.wx_version,
        probe.storage_root.is_some(),
        probe.account_count,
        verified,
        status.available,
        status.reason.map(|e| e.code)
    );
    assert!(!status.available || verified);
}
