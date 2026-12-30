"""Exercise the authenticated WePulse loopback API with the official MCP client."""
import asyncio
import sys
from datetime import timedelta

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client


async def probe():
    # The Rust fixture sends its temporary credential over stdin, never via a URL.
    secret = sys.stdin.readline().strip()
    assert secret
    url = f"http://127.0.0.1:{int(sys.argv[1])}/mcp"
    async with httpx.AsyncClient(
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
                granted = sys.argv[2] == "granted"
                assert ("wechat.media.get_avatar_url" in names) == granted
                assert ("wechat.moments.list_timeline" in names) == granted

                async def query(name, **params):
                    result = await client.call_tool(name, params)
                    assert not result.isError and result.structuredContent is not None, name
                    return result.structuredContent

                status = await query("wechat.core.get_status")
                assert status["toolCount"] == len(names) and status["readOnly"] is True
                chat = "a@chatroom"
                grouped = await query("wechat.chat.list_sessions")
                assert grouped["count"] == 1 and grouped["items"][0]["id"] == chat
                members = await query("wechat.contacts.get_group_members", chatroomId=chat)
                assert members["source"] == ("directory" if granted else "speakers")
                summary = await query("wechat.analytics.get_wrapped_card", year=2026, card_id="overview")
                assert summary["data"]["received"] == 3
                bundle = await query("wechat.mobile.get_session_bundle", session_id=chat, limit=2, include_analytics=True)
                assert bundle["nextOffset"] == 2 and bundle["analytics"]["received"] == 3
                if granted:
                    assert (await query("wechat.moments.list_timeline"))["count"] == 0
                    assert (await query("wechat.favorites.list_items"))["count"] == 0
                    avatar = await query("wechat.media.get_avatar_url", username="user", group_id=chat)
                    assert avatar["url"].startswith(url.removesuffix("/mcp") + "/api/v1/media/avatar-")
                    response = await http.get(avatar["url"])
                    assert response.status_code == 200 and response.content == bytes([1, 2, 3])
                else:
                    denied = await client.call_tool("wechat.media.get_avatar_url", {"username": "user"})
                    assert denied.isError
                args = {"query": "会议", "limit": 2}
                first = await client.call_tool("wechat.chat.search_messages", args)
                assert not first.isError and first.structuredContent["count"] == 2
                args["cursor"] = first.structuredContent["next_cursor"]
                second = await client.call_tool("wechat.chat.search_messages", args)
                assert not second.isError and second.structuredContent["count"] == 1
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
                print(f"PASS MCP {hello.protocolVersion}: {len(names)} read-only tools, search, pagination, scope")


if __name__ == "__main__":
    asyncio.run(probe())
