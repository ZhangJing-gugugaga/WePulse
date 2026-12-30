use super::*;
use crate::ipc::cmd_integration::tests::sample;

#[test]
fn allowed_hosts_are_exact_and_favicon_discards_page_details() {
    for name in [
        "*.example.com",
        "https://example.com",
        "127.0.0.1",
        "127.1",
        "[::1]",
        "local",
        "device.local",
        "example.com:80",
        "site.example/",
        "a..b",
        "x.internal",
    ] {
        assert!(Remote::new(vec![name.to_owned()]).is_err(), "{name}");
    }
    assert!(Remote::new(vec![]).is_err());
    assert!(Remote::new(vec!["ok.example".into(); 17]).is_err());
    let remote = Remote::new(vec!["cdn.example".into(), "CDN.example".into()]).unwrap();
    assert_eq!(remote.hosts, ["cdn.example"]);
    for url in [
        "http://cdn.example/",
        "https://cdn.example:444/",
        "https://cdn.example.other/",
        "https://other.cdn.example/",
        "https://u@cdn.example/",
        "https://127.0.0.1/",
        "file:///example",
        "https://cdn.example@other.example/",
    ] {
        assert!(remote.target(url, Kind::Image).is_err(), "{url}");
    }
    let input = "https://cdn.example/news?id=10#section";
    assert_eq!(
        remote.target(input, Kind::Icon).unwrap().as_str(),
        "https://cdn.example/favicon.ico"
    );
    assert_eq!(
        remote.target(input, Kind::Image).unwrap().as_str(),
        "https://cdn.example/news?id=10"
    );
}

#[test]
fn local_special_and_mapped_addresses_are_never_connection_targets() {
    for addr in [
        "0.0.0.0",
        "127.0.0.1",
        "10.2.3.4",
        "172.16.0.1",
        "192.168.0.1",
        "169.254.1.2",
        "100.64.0.1",
        "192.0.2.1",
        "198.18.0.1",
        "224.0.0.1",
        "255.255.255.255",
        "::1",
        "fe80::1",
        "fd00::1",
        "::ffff:127.0.0.1",
        "64:ff9b::1",
        "2001:db8::1",
        "2002::1",
        "ff02::1",
    ] {
        assert!(!public(addr.parse().unwrap()), "{addr}");
    }
    assert!(public("1.1.1.1".parse().unwrap()));
    assert!(public("2606:4700:4700::1111".parse().unwrap()));
}

#[test]
fn media_limits_and_formats_are_enforced_even_without_a_length() {
    let png = &b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"[..];
    let video = &b"\0\0\0\x18ftypmp42\0\0\0\0"[..];
    assert_eq!(read_media(png, None, Kind::Image).unwrap().0, "image/png");
    assert_eq!(read_media(video, None, Kind::Video).unwrap().0, "video/mp4");
    assert!(read_media(png, None, Kind::Video).is_err());
    assert!(read_media(&b"\0\0\0\x18ftypavif\0\0\0\0"[..], None, Kind::Video).is_err());
    assert!(read_media(video, None, Kind::Image).is_err());
    assert!(read_media("<svg></svg>".as_bytes(), None, Kind::Icon).is_err());
    assert_eq!(read_media(png, Some(200), Kind::Image), Err(UNAVAILABLE));
    assert_eq!(read_media(png, Some(11 * MB), Kind::Image), Err(LARGE));
    assert_eq!(read_media(std::io::repeat(0), None, Kind::Icon), Err(LARGE));
}

#[test]
fn links_are_short_lived_and_invalidated_on_lock_or_token_rotation() {
    let (state, mut api) = sample();
    let issue = |api: &Service| {
        mcp::dispatch(&state,api,json!({"jsonrpc":"2.0","id":1,"method":"tools/call",
        "params":{"name":"wechat.media.get_proxy_image_url","arguments":{"url":"https://cdn.example/pic"}}})).unwrap()["result"].clone()
    };
    assert_eq!(issue(&api)["isError"], true);
    api.remote = Remote::new(vec!["cdn.example".into()]).unwrap();
    let link = issue(&api);
    assert_eq!(link["isError"], false);
    assert!(!link.to_string().contains("cdn.example"));
    let id = link["structuredContent"]["url"]
        .as_str()
        .unwrap()
        .rsplit('/')
        .next()
        .unwrap();
    assert_eq!(api.remote.ticket(id).unwrap().kind, Kind::Image);
    api.remote.tickets.lock().unwrap().get_mut(id).unwrap().at -= TTL;
    assert_eq!(api.remote.download(&state, &api, id), Err(NOT_FOUND));
    let _ = issue(&api);
    assert_eq!(api.remote.tickets.lock().unwrap().len(), 1);
    for _ in 1..128 {
        assert_eq!(issue(&api)["isError"], false);
    }
    assert_eq!(issue(&api)["isError"], true);
    api.disconnect();
    assert!(api.remote.tickets.lock().unwrap().is_empty());
    state.locked.store(true, Ordering::Release);
    assert_eq!(issue(&api)["isError"], true);
    assert_eq!(api.remote.download(&state, &api, id), Err(PAUSED));
}

#[test]
#[ignore = "仅在手动验证时读取 Python 官网公开图标和图片，以及 MDN 示例视频"]
fn public_media_through_loopback() {
    let (state, mut api) = sample();
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    api.port = listener.local_addr().unwrap().port();
    api.remote = Remote::new(vec![
        "www.python.org".into(),
        "developer.mozilla.org".into(),
    ])
    .unwrap();
    for (route, url, expected) in [
        (
            "remote/image",
            "https://www.python.org/static/community_logos/python-logo-only.png",
            "image/png",
        ),
        ("remote/favicon", "https://www.python.org/", "image/"),
        (
            "remote/video",
            "https://developer.mozilla.org/shared-assets/videos/flower.mp4",
            "video/mp4",
        ),
    ] {
        let link = api.remote.issue(&api, route, &json!({"url":url})).unwrap();
        let target = Url::parse(link["url"].as_str().unwrap()).unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut server, _) = listener.accept().unwrap();
        write!(
            client,
            "GET {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\n\r\n",
            target.path(),
            api.port,
            api.token.lock().unwrap()
        )
        .unwrap();
        let reader = std::thread::spawn(move || {
            let mut output = Vec::new();
            client.read_to_end(&mut output).unwrap();
            output
        });
        api.serve(&mut server, &state).unwrap();
        drop(server);
        let output = reader.join().unwrap();
        assert!(String::from_utf8_lossy(&output[..output.len().min(180)])
            .contains(&format!("Content-Type: {expected}")));
        println!("PASS {route}: {} bytes with HTTP headers", output.len());
    }
}
