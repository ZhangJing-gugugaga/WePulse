"""Exercise the authenticated WePulse loopback API with the official MCP client."""
import asyncio
import base64
import ssl
import sys
from datetime import timedelta

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client


async def probe():
    # The Rust fixture sends its temporary credential over stdin, never via a URL.
    secret = sys.stdin.readline().strip()
    assert secret
    scheme = "https" if sys.argv[2] == "https" else "http"
    url = f"{scheme}://127.0.0.1:{int(sys.argv[1])}/mcp"
    trust = ssl.create_default_context(cadata=sys.stdin.read()) if scheme == "https" else True
    async with httpx.AsyncClient(
        verify=trust,
        trust_env=False,
        follow_redirects=False,
        headers={"Authorization": f"Bearer {secret}"},
    ) as http:
        async with streamable_http_client(url, http_client=http) as (read, write, _):
            async with ClientSession(read, write, read_timeout_seconds=timedelta(seconds=15)) as client:
                hello = await client.initialize()
                assert hello.serverInfo.name == "wepulse"
                await client.send_ping()
                tools = (await client.list_tools()).tools
                names = {tool.name for tool in tools}
                assert len(names) == len(tools)
                assert all(t.annotations and t.annotations.readOnlyHint for t in tools)
                assert "wechat.chat.search_messages" in names
                assert "wechat.chat.send_text" not in names
                granted = sys.argv[2] != "default"
                remote = sys.argv[2] in ("remote", "https")
                assert ("wechat.media.get_avatar_url" in names) == granted
                assert ("wechat.moments.list_timeline" in names) == granted

                checked = set()

                async def query(name, **params):
                    result = await client.call_tool(name, params)
                    assert not result.isError and result.structuredContent is not None, name
                    checked.add(name)
                    return result.structuredContent

                status = await query("wechat.core.get_status")
                assert status["toolCount"] == len(names) and status["readOnly"] is True
                chat = "a@chatroom"
                grouped = await query("wechat.chat.list_sessions", keyword="甲")
                assert grouped["count"] == 1 and grouped["items"][0]["id"] == chat
                assert grouped["items"][0]["isMuted"] is (True if granted else None)
                members = await query("wechat.contacts.get_group_members", chatroomId=chat)
                assert members["source"] == ("directory" if granted else "speakers")
                summary = await query("wechat.analytics.get_wrapped_card", year=2026, card_id="overview")
                assert summary["data"]["received"] == 3
                bundle = await query("wechat.mobile.get_session_bundle", session_id=chat, limit=2, include_analytics=True)
                assert bundle["nextOffset"] == 2 and bundle["analytics"]["received"] == 3
                directory = await query("wechat.core.list_tools")
                assert {t["name"] for t in directory["tools"]} == names
                for key in ["list_accounts", "get_account_info"]:
                    assert (await query("wechat.core." + key))["current"] == "acct"
                for key, params in [
                    ("contacts.list_contacts", {"keyword": "甲"}),
                    ("contacts.resolve_contact", {"query": "甲"}),
                    ("contacts.get_contact_profile", {"username": chat}),
                    ("chat.resolve_session", {"query": "甲"}),
                    ("mobile.resolve_target", {"query": "甲"}),
                ]:
                    result = await query("wechat." + key, **params)
                    assert [item["id"] for item in result["items"]] == [chat], key
                    if key in ("contacts.list_contacts", "contacts.resolve_contact"):
                        assert "contacts" not in result
                        assert set(result["items"][0]) == {"name", "id", "username"}
                assert (await query("wechat.chat.get_messages", username=chat))["count"] == 3
                for name in ["wechat.chat.get_message_around", "wechat.mobile.get_chat_context",
                             "alpha.messages.resolve_search_hit"]:
                    arg = {"id": "2"} if name.startswith("alpha") else {"anchor_id": "2"}
                    result = await query(name, username=chat, **arg)
                    assert any(str(row["id"]) == "2" for row in result["items"]), name
                assert (await query("wechat.chat.get_message_anchor", username=chat))["items"][0]["id"] == "1"
                for key, args in [("list_search_senders", {"query": "会议"}),
                                  ("get_daily_message_counts", {"username": chat})]:
                    data = await query("wechat.chat." + key, **args)
                    assert data["items"][0]["count"] == 3
                card_args = {"username": chat, "server_id": "802"}
                assert (await query("wechat.chat.get_message_raw", **card_args))["subtype"] == 19
                for key in ["resolve_chat_history", "resolve_app_message"]:
                    card = await query("wechat.chat." + key, **card_args)
                    assert card["kind"] == "history" and card["title"] == "会议纪要"
                    assert card["preview"] and "lines" not in card  # Only the title was saved.
                assert (await query("wepulse.list_stars"))["items"][0]["id"] == "3"
                revoked = await query("wechat.forensics.list_records", dataset="withdrawals")
                assert revoked["count"] == 1 and "会议 6" not in str(revoked)
                meta = await query("wechat.analytics.get_wrapped_meta")
                assert meta["years"] == [2026, 2025]
                annual = await query("wechat.analytics.get_wrapped_annual", year=2026)
                assert annual["received"] == 3
                assert (await query("wechat.biz.list_accounts"))["items"][0]["id"] == "gh_pay"
                assert (await query("wechat.biz.get_pay_records"))["count"] == 4
                assert (await query("wechat.biz.get_messages", username="gh_pay"))["count"] == 4
                home = await query("wechat.mobile.get_home_snapshot")
                assert {item["id"] for item in home["sessions"]} == {chat, "gh_pay"}
                assert (await query("wechat.mobile.get_overview"))["count"] == 2
                totals = await query("wechat.mobile.get_analytics", username=chat)
                assert totals["received"] == 3
                for name in ["alpha.messages.search_page", "wechat.mobile.search_context",
                             "wechat.mobile.search_chat"]:
                    assert (await query(name, username=chat, query="会议"))["count"] == 3
                if granted:
                    timeline = await query("wechat.moments.list_timeline")
                    assert [row["id"] for row in timeline["items"]] == ["post"]
                    favorite = await query("wechat.favorites.list_items")
                    assert [row["id"] for row in favorite["items"]] == ["saved"]
                    for package in ["moments", "mobile"]:
                        hit = await query(f"wechat.{package}.search_moments", query="样书")
                        assert hit["items"][0]["username"] == "acct"
                    assert (await query("wechat.moments.list_users"))["count"] == 1
                    assert (await query("wechat.moments.get_self_info"))["profile"]["username"] == "acct"

                    async def download(file, mime):
                        assert file["type"] == mime
                        assert file["url"].startswith(url.removesuffix("/mcp") + "/api/v1/media/")
                        response = await http.get(file["url"])
                        assert response.status_code == 200 and response.content == bytes([1, 2, 3])
                        assert response.headers["content-type"] == mime

                    for tool, index, mime in [
                        ("get_article_thumb_url", 0, "image/png"),
                        ("get_media_url", 0, "image/png"),
                        ("get_local_video_url", 1, "video/mp4"),
                    ]:
                        file = await query("wechat.moments." + tool, post_id="post", idx=index)
                        await download(file, mime)
                    for kind, server, mime in [
                        ("image", "901", "image/png"), ("emoji", "902", "image/gif"),
                        ("voice", "903", "audio/wav"), ("video", "904", "video/mp4"),
                        ("video_thumb", "904", "image/png"),
                    ]:
                        file = await query(f"wechat.media.get_chat_{kind}_url", username="gh_pay", server_id=server)
                        await download(file, mime)
                    by_md5 = await query("wechat.media.get_decrypted_resource_url", md5="5289df737df57326fcdd22597afb1fac")
                    await download(by_md5, "image/png")
                    for tool in ["get_message_media_bundle", "get_media_links"]:
                        media = await query("wechat.mobile." + tool, username="gh_pay", server_id="904")
                        assert [file["type"] for file in media["media"]] == ["video/mp4", "image/png"]
                    avatar_tool = "wechat.media.get_avatar_url"
                    reply = await client.call_tool(avatar_tool, {"username": "user", "group_id": chat})
                    assert not reply.isError and len(reply.content) == 2
                    checked.add(avatar_tool)
                    avatar = reply.structuredContent
                    inline = reply.content[1]
                    assert inline.type == "image" and inline.mimeType == "image/png"
                    assert inline.data == "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
                    assert avatar["url"].startswith(url.removesuffix("/mcp") + "/api/v1/media/avatar-")
                    response = await http.get(avatar["url"])
                    assert response.status_code == 200 and response.content == base64.b64decode(inline.data)
                    hit = await query("alpha.messages.resolve_search_hit", id="7", username="gh_pay")
                    assert len(hit["items"]) == 1 and hit["items"][0]["id"] == "7"
                    assert hit["media"][0]["type"] == "image/png"
                    assert hit["not_inlined"][0]["reason"] == "format_mismatch"
                    for message_id in ["4", "5", "6"]:
                        assert (await client.call_tool("alpha.messages.resolve_search_hit", {"id": message_id})).isError
                else:
                    denied = await client.call_tool("wechat.media.get_avatar_url", {"username": "user"})
                    assert denied.isError
                for tool in ["wechat.biz.get_proxy_image_url", "wechat.media.get_proxy_image_url",
                             "wechat.media.get_favicon_url", "wechat.moments.get_remote_video_url"]:
                    assert (tool in names) == remote
                    source = "https://cdn.example/path?demo=1"
                    if remote:
                        link = await query(tool, url=source)
                        assert link["expires_in"] == 300
                        prefix = url.removesuffix("/mcp") + "/api/v1/media/proxy/"
                        assert link["url"].startswith(prefix) and len(link["url"].removeprefix(prefix)) == 32
                        assert "cdn.example" not in str(link) and "demo" not in str(link)
                    else:
                        assert (await client.call_tool(tool, {"url": source})).isError
                    for args in [{"url": "https://other.example/"}, {"url": source, "account": "other"}]:
                        assert (await client.call_tool(tool, args)).isError
                exports = url.removesuffix("/mcp") + "/api/v1/exports"
                malformed = await http.post(exports, json={"conversation_id": chat, "format": "json",
                    "start_time_unix_ms": "1793786400001", "end_time_unix_ms": "1793786400000"})
                assert malformed.status_code == 400 and "INVALID_ARGUMENT" in malformed.text
                if granted:
                    for invalid in [{"usernames": []}, {"author": "user"}, {"offset": 1}]:
                        response = await http.post(url.removesuffix("/mcp") + "/api/v1/sns/export", json=invalid)
                        assert response.status_code == 400 and "INVALID_ARGUMENT" in response.text
                args = {"query": "会议", "limit": 2}
                first = await client.call_tool("wechat.chat.search_messages", args)
                assert not first.isError and first.structuredContent["count"] == 2
                args["cursor"] = first.structuredContent["next_cursor"]
                second = await client.call_tool("wechat.chat.search_messages", args)
                assert not second.isError and second.structuredContent["count"] == 1
                checked.add("wechat.chat.search_messages")
                items = first.structuredContent["items"] + second.structuredContent["items"]
                assert {item["id"] for item in items} == {"1", "2", "3"}
                assert all(item["conversation_id"] == "a@chatroom" for item in items)
                for deny in [{"account": "other"}, {"unexpected": True}]:
                    denied = await client.call_tool("wechat.chat.search_messages", {"query": "会议", **deny})
                    assert denied.isError and not denied.structuredContent
                hidden = await client.call_tool(
                    "wechat.chat.search_messages", {"query": "会议", "session_id": "b"}
                )
                assert not hidden.isError and hidden.structuredContent["count"] == 0
                assert checked == names, (names - checked, checked - names)
                print(f"PASS MCP {hello.protocolVersion} ({sys.argv[2]}): invoked {len(checked)}/{len(names)} read-only tools, pagination, scope")


if __name__ == "__main__":
    asyncio.run(probe())
