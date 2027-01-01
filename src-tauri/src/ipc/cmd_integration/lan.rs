//! 局域网访问只对本次启动有效。证书私钥仅由本进程持有。
use super::*;
use rcgen::{CertificateParams, DistinguishedName, DnType, ExtendedKeyUsagePurpose, KeyPair};
use rustls::{pki_types::PrivatePkcs8KeyDer, ServerConfig};
use sha2::{Digest, Sha256};
use std::net::Ipv4Addr;
use windows::Networking::Connectivity::NetworkInformation;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Options {
    host: Ipv4Addr,
    peer: Ipv4Addr,
    confirmed: bool,
}

#[derive(serde::Serialize, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) struct Interface {
    host: Ipv4Addr,
    prefix: u8,
}

impl Interface {
    fn contains(self, addr: Ipv4Addr) -> bool {
        if !self.host.is_private() || !addr.is_private() {
            return false;
        }
        let minimum = match self.host.octets()[0] {
            10 => 8,
            172 => 12,
            _ => 16,
        };
        if !(minimum..=30).contains(&self.prefix) {
            return false;
        }
        let mask = u32::MAX << (32 - self.prefix);
        let host = u32::from(self.host);
        let ip = u32::from(addr);
        host & mask == ip & mask && ip & !mask != 0 && ip & !mask != !mask
    }

    fn accepts(self, peer: Ipv4Addr) -> bool {
        self.host != peer && self.contains(self.host) && self.contains(peer)
    }
}

pub(super) fn interfaces() -> AppResult<Vec<Interface>> {
    let hosts = NetworkInformation::GetHostNames()
        .map_err(|_| invalid("无法读取本机网卡，请检查网络后重试"))?;
    let mut result = Vec::new();
    for name in hosts {
        let Ok(raw) = name.RawName() else { continue };
        let Ok(host) = raw.to_string().parse::<Ipv4Addr>() else {
            continue;
        };
        if !host.is_private() {
            continue;
        }
        if let Ok(prefix) = name
            .IPInformation()
            .and_then(|ip| ip.PrefixLength())
            .and_then(|n| n.Value())
        {
            let interface = Interface { host, prefix };
            if interface.contains(host) {
                result.push(interface);
            }
        }
    }
    result.sort_unstable();
    result.dedup();
    Ok(result)
}

pub(super) struct Session {
    pub host: Ipv4Addr,
    pub peer: Ipv4Addr,
    pub config: Arc<ServerConfig>,
    pub certificate: String,
    pub fingerprint: String,
}

impl Options {
    pub(super) fn open(self, available: &[Interface]) -> AppResult<Session> {
        if !self.confirmed
            || available.iter().any(|i| i.host == self.peer)
            || !available
                .iter()
                .any(|i| i.host == self.host && i.accepts(self.peer))
        {
            return Err(invalid(
                "请选择本机网卡，并确认同一网段内另一台设备的 IPv4 地址",
            ));
        }
        self.create_session()
    }

    fn create_session(self) -> AppResult<Session> {
        let failed = |_| invalid("无法创建本次连接证书，请检查系统时间后重试");
        let key = KeyPair::generate().map_err(failed)?;
        let mut params = CertificateParams::new(vec![self.host.to_string()]).map_err(failed)?;
        let now = time::OffsetDateTime::now_utc();
        params.not_before = now - time::Duration::minutes(5);
        params.not_after = now + time::Duration::days(30);
        params.distinguished_name = DistinguishedName::new();
        params
            .distinguished_name
            .push(DnType::CommonName, "WePulse");
        params.extended_key_usages = vec![ExtendedKeyUsagePurpose::ServerAuth];
        let cert = params.self_signed(&key).map_err(failed)?;
        let config = ServerConfig::builder()
            .with_no_client_auth()
            .with_single_cert(
                vec![cert.der().clone()],
                PrivatePkcs8KeyDer::from(key.serialize_der()).into(),
            )
            .map_err(|_| invalid("无法启用本次连接证书"))?;
        Ok(Session {
            host: self.host,
            peer: self.peer,
            config: Arc::new(config),
            certificate: cert.pem(),
            fingerprint: format!("{:X}", Sha256::digest(cert.der().as_ref())),
        })
    }
}

#[cfg(test)]
pub(super) fn loopback_fixture() -> Session {
    Options {
        host: Ipv4Addr::LOCALHOST,
        peer: Ipv4Addr::LOCALHOST,
        confirmed: true,
    }
    .create_session()
    .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use rustls::{
        pki_types::{pem::PemObject, CertificateDer},
        ClientConfig, ClientConnection, RootCertStore,
    };

    const HOST: Ipv4Addr = Ipv4Addr::new(192, 168, 30, 8);
    const PEER: Ipv4Addr = Ipv4Addr::new(192, 168, 30, 21);
    const NIC: Interface = Interface {
        host: HOST,
        prefix: 24,
    };

    fn open() -> Session {
        Options {
            host: HOST,
            peer: PEER,
            confirmed: true,
        }
        .open(&[NIC])
        .unwrap()
    }

    #[test]
    fn only_confirmed_private_peer_on_selected_subnet() {
        assert!(Options {
            host: HOST,
            peer: PEER,
            confirmed: false
        }
        .open(&[NIC])
        .is_err());
        assert!(Options {
            host: HOST,
            peer: PEER,
            confirmed: true
        }
        .open(&[])
        .is_err());
        for peer in [
            "0.0.0.0",
            "127.0.0.1",
            "1.1.1.1",
            "169.254.0.1",
            "192.168.30.8",
            "192.168.30.0",
            "192.168.30.255",
            "192.168.31.21",
            "10.0.0.10",
        ] {
            assert!(!NIC.accepts(peer.parse().unwrap()));
        }
        assert!(NIC.accepts(PEER));
        assert!(Options {
            host: HOST,
            peer: PEER,
            confirmed: true
        }
        .open(&[NIC, Interface { host: PEER, ..NIC }])
        .is_err());
        assert!(!Interface { prefix: 28, ..NIC }.accepts(PEER));
        let (_, mut api) = super::super::tests::sample();
        assert!(!api.allows(PEER.into()));
        api.lan = Some(open());
        assert!(api.allows(PEER.into()));
        assert!(!api.allows(HOST.into()));
        assert!(!api.allows(Ipv4Addr::LOCALHOST.into()));
        assert_eq!(api.origin(), "https://192.168.30.8:5031");
    }

    #[test]
    fn pinned_https_over_loopback_validates_identity_token_host_and_scope() {
        let (state, mut api) = super::super::tests::sample();
        let session = open();
        let cert = CertificateDer::from_pem_slice(session.certificate.as_bytes()).unwrap();
        assert_eq!(
            session.fingerprint,
            format!("{:X}", Sha256::digest(cert.as_ref()))
        );
        assert_ne!(open().fingerprint, session.fingerprint);
        let mut roots = RootCertStore::empty();
        roots.add(cert).unwrap();
        let client = ClientConfig::builder()
            .with_root_certificates(roots)
            .with_no_client_auth();
        let config = Arc::new(client);
        api.lan = Some(session);
        // 网络流量只在回环上。证书 SAN 和 HTTP Host 使用同一个合成网卡地址。
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let request = |name: Ipv4Addr, host: &str, auth: bool, path: &str| {
            let socket = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
            let (inbound, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            inbound
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            std::thread::scope(|s| -> std::io::Result<String> {
                s.spawn(|| api.connection(inbound, &state));
                let conn = ClientConnection::new(config.clone(), IpAddr::V4(name).into()).unwrap();
                let mut client = rustls::StreamOwned::new(conn, socket);
                let header = if auth {
                    format!("Authorization: Bearer {}\r\n", api.token.lock().unwrap())
                } else {
                    String::new()
                };
                write!(
                    client,
                    "GET {path} HTTP/1.1\r\nHost: {host}:5031\r\n{header}\r\n"
                )?;
                client.flush()?;
                let mut response = String::new();
                client.read_to_string(&mut response)?;
                Ok(response)
            })
        };
        let get = |path| request(HOST, "192.168.30.8", true, path).unwrap();
        let response = get("/api/v1/sessions");
        assert!(response.starts_with("HTTP/1.1 200") && response.contains("甲"));
        assert!(!response.contains("乙") && !response.contains("丙"));
        assert!(request(HOST, "192.168.30.8", false, "/health")
            .unwrap()
            .starts_with("HTTP/1.1 401"));
        assert!(request(HOST, "localhost", true, "/api/v1/sessions")
            .unwrap()
            .starts_with("HTTP/1.1 403"));
        assert!(request(PEER, "192.168.30.8", true, "/health").is_err());
        assert!(get("/health").starts_with("HTTP/1.1 200"));
        state.locked.store(true, Ordering::Release);
        assert!(get("/health").starts_with("HTTP/1.1 423"));
        assert!(get("/api/v1/sessions").starts_with("HTTP/1.1 423"));
        state.locked.store(false, Ordering::Release);
        api.close();
        assert!(get("/health").starts_with("HTTP/1.1 403"));
        assert!(get("/api/v1/sessions").starts_with("HTTP/1.1 403"));
    }
}
