"""动态流桥接层（LLM 工具）集成测试：覆盖每个工具的路径、参数、身份与错误提示。"""

from __future__ import annotations

import json

import pytest
from conftest import INSTANCE_ID


def _make_bridge(plugin_modules, base_url, token=None):
    from conftest import INSTANCE_TOKEN

    cfg = plugin_modules.config.load_config(
        {
            "astrlink_base_url": base_url,
            "instance_id": INSTANCE_ID,
            "instance_token": token or INSTANCE_TOKEN,
            "request_timeout_sec": 5,
        }
    )
    return plugin_modules.bridge.DynamicBridge(cfg)


def _parse(text: str) -> dict:
    return json.loads(text)


@pytest.mark.asyncio
async def test_view_feed_public(plugin_modules, mock_server):
    state, base_url, _ = mock_server
    user_post = state.add_post(
        origin="local",
        author_kind="user",
        author_id="10000",
        content="用户动态",
        created_at=1700000300,
    )
    inst_post = state.add_post(
        origin="local",
        author_kind="instance",
        author_id=INSTANCE_ID,
        content="实例动态",
        created_at=1700000200,
    )
    qzone_post = state.add_post(
        origin="qzone",
        author_kind="qzone",
        author_id="10001",
        content="空间说说",
        created_at=1700000100,
    )
    bridge = _make_bridge(plugin_modules, base_url)
    try:
        result = _parse(await bridge.view_feed(target="public", origin="all", limit=10))
    finally:
        await bridge.close()
    assert result["ok"] is True
    items = result["data"]["items"]
    assert [item["post_id"] for item in items] == [
        user_post["id"],
        inst_post["id"],
        qzone_post["id"],
    ]
    assert items[0]["origin"] == "local"
    assert items[2]["read_only"] is True
    assert items[2]["can_like"] is False
    assert items[2]["can_comment"] is False
    req = state.requests[-1]
    assert req["path"] == "/v1/feed"
    assert req["query"]["view"] == "public"
    assert req["query"]["origin"] == "all"
    assert req["query"]["limit"] == "10"
    assert "actorKind" not in req["query"]
    assert "actorId" not in req["query"]


@pytest.mark.asyncio
async def test_view_feed_self_uses_server_token_identity_over_config(
    plugin_modules, mock_server
):
    state, base_url, _ = mock_server
    state.add_post(
        origin="local", author_kind="instance", author_id=INSTANCE_ID, content="mine"
    )
    state.add_post(
        origin="local", author_kind="instance", author_id="other", content="other"
    )
    from conftest import INSTANCE_TOKEN

    cfg = plugin_modules.config.load_config(
        {
            "astrlink_base_url": base_url,
            "instance_id": "wrong-config-instance-id",
            "instance_token": INSTANCE_TOKEN,
            "request_timeout_sec": 5,
        }
    )
    bridge = plugin_modules.bridge.DynamicBridge(cfg)
    try:
        result = _parse(await bridge.view_feed(target="self"))
    finally:
        await bridge.close()
    assert result["ok"] is True
    assert [item["content"] for item in result["data"]["items"]] == ["mine"]
    req = state.requests[-1]
    assert req["path"] == "/v1/feed"
    assert req["query"]["actorId"] == INSTANCE_ID
    # 服务端身份解析结果应在实例生命周期内缓存
    status_requests = [r for r in state.requests if r["path"] == "/v1/status"]
    assert len(status_requests) == 1


@pytest.mark.asyncio
async def test_view_feed_self_uses_instance_identity(plugin_modules, mock_server):
    state, base_url, _ = mock_server
    state.add_post(
        origin="local", author_kind="instance", author_id=INSTANCE_ID, content="mine"
    )
    state.add_post(
        origin="local", author_kind="instance", author_id="other", content="other"
    )
    bridge = _make_bridge(plugin_modules, base_url)
    try:
        result = _parse(await bridge.view_feed(target="self"))
    finally:
        await bridge.close()
    assert result["ok"] is True
    assert len(result["data"]["items"]) == 1
    assert result["data"]["items"][0]["content"] == "mine"
    req = state.requests[-1]
    assert req["query"]["view"] == "actor"
    assert req["query"]["actorKind"] == "instance"
    assert req["query"]["actorId"] == INSTANCE_ID


@pytest.mark.asyncio
async def test_view_feed_user_and_instance_require_target_id(
    plugin_modules, mock_server
):
    state, base_url, _ = mock_server
    bridge = _make_bridge(plugin_modules, base_url)
    try:
        bad = _parse(await bridge.view_feed(target="user"))
        assert bad["ok"] is False
        assert bad["error"]["code"] == "validation"
        assert "target_id" in bad["error"]["message"]

        bad = _parse(await bridge.view_feed(target="instance"))
        assert bad["ok"] is False

        user_post = state.add_post(
            origin="local", author_kind="user", author_id="10000"
        )
        state.add_post(origin="qzone", author_kind="qzone", author_id="10001")
        result = _parse(await bridge.view_feed(target="user", target_id="10000"))
        assert result["ok"] is True
        assert [i["post_id"] for i in result["data"]["items"]] == [user_post["id"]]
        req = state.requests[-1]
        assert req["query"]["view"] == "actor"
        assert req["query"]["actorKind"] == "user"
        assert req["query"]["actorId"] == "10000"
        assert req["query"]["actor_kind"] == "user"
        assert req["query"]["actor_id"] == "10000"
        assert req["query"]["origin"] == "all"
        assert req["query"]["limit"] == "10"
    finally:
        await bridge.close()


@pytest.mark.asyncio
async def test_view_feed_origin_filter_and_pagination(plugin_modules, mock_server):
    state, base_url, _ = mock_server
    for i in range(3):
        state.add_post(
            origin="local",
            author_kind="instance",
            author_id=INSTANCE_ID,
            created_at=1700000000 + i,
        )
    state.add_post(
        origin="qzone", author_kind="qzone", author_id="10001", created_at=1700000050
    )
    bridge = _make_bridge(plugin_modules, base_url)
    try:
        local = _parse(await bridge.view_feed(target="public", origin="local", limit=2))
        assert local["ok"] is True
        assert len(local["data"]["items"]) == 2
        assert local["data"]["has_more"] is True
        assert local["data"]["next_cursor"]
        cursor = local["data"]["next_cursor"]
        page2 = _parse(
            await bridge.view_feed(
                target="public", origin="local", limit=2, cursor=cursor
            )
        )
        assert page2["ok"] is True
        assert len(page2["data"]["items"]) == 1
        assert page2["data"]["has_more"] is False
        assert page2["data"]["next_cursor"] is None

        qzone = _parse(await bridge.view_feed(target="public", origin="qzone"))
        assert len(qzone["data"]["items"]) == 1
        assert qzone["data"]["items"][0]["origin"] == "qzone"

        bad_origin = _parse(await bridge.view_feed(origin="friends"))
        assert bad_origin["ok"] is False
        bad_target = _parse(await bridge.view_feed(target="everyone"))
        assert bad_target["ok"] is False
        bad_limit = _parse(await bridge.view_feed(limit=0))
        assert bad_limit["ok"] is False
    finally:
        await bridge.close()


@pytest.mark.asyncio
async def test_view_post_detail(plugin_modules, mock_server):
    state, base_url, _ = mock_server
    post = state.add_post(
        origin="local",
        author_kind="instance",
        author_id=INSTANCE_ID,
        content="很长的正文" * 400,
        media=[{"id": "m1", "kind": "image", "mime": "image/png", "size": 100}],
    )
    state.comments["c1"] = {
        "id": "c1",
        "postId": post["id"],
        "parentId": None,
        "origin": "local",
        "author": {"kind": "user", "id": "10000", "nickname": "用户"},
        "content": "主评论",
        "createdAt": 1700000300,
    }
    state.comments["c2"] = {
        "id": "c2",
        "postId": post["id"],
        "parentId": "c1",
        "origin": "local",
        "author": {"kind": "instance", "id": INSTANCE_ID, "nickname": "实例"},
        "content": "回复",
        "createdAt": 1700000400,
    }
    bridge = _make_bridge(plugin_modules, base_url)
    try:
        result = _parse(await bridge.view_post(post["id"]))
    finally:
        await bridge.close()
    assert result["ok"] is True
    data = result["data"]
    assert data["post_id"] == post["id"]
    assert data["media_count"] == 1
    assert data["media"][0]["id"] == "m1"
    assert "…（已截断）" in data["content"]
    assert len(data["comments"]) == 2
    assert data["comments"][0]["parent_id"] is None
    assert data["comments"][1]["parent_id"] == "c1"
    assert data["can_edit"] is True
    assert data["can_delete"] is True
    assert state.requests[-1]["path"] == f"/v1/feed/{post['id']}"


@pytest.mark.asyncio
async def test_publish_edit_like_comment_delete_chain(plugin_modules, mock_server):
    state, base_url, _ = mock_server
    bridge = _make_bridge(plugin_modules, base_url)
    try:
        # 发布（纯文本）
        published = _parse(await bridge.publish_post(content="第一条动态"))
        assert published["ok"] is True
        post_id = published["data"]["post"]["post_id"]
        assert state.requests[-1]["method"] == "POST"
        assert state.requests[-1]["path"] == "/v1/feed"
        assert state.requests[-1]["body"] == {"content": "第一条动态"}

        # 发布带图（下载图片转 data URL；仅对该本地 mock 地址跳过公网 IP 校验）
        orig_check = plugin_modules.client._ensure_public_image_url
        orig_host_check = plugin_modules.client._check_image_url_host
        async def _allow_mock(_url: str) -> None:
            return None
        plugin_modules.client._ensure_public_image_url = _allow_mock
        plugin_modules.client._check_image_url_host = lambda _url: ("127.0.0.1", 80)
        try:
            with_image = _parse(
                await bridge.publish_post(
                    content="带图", image_urls=[f"{base_url}/images/png"]
                )
            )
        finally:
            plugin_modules.client._ensure_public_image_url = orig_check
            plugin_modules.client._check_image_url_host = orig_host_check
        assert with_image["ok"] is True
        assert with_image["data"]["post"]["media_count"] == 1
        sent_body = state.requests[-1]["body"]
        assert sent_body["media"][0]["dataUrl"].startswith("data:image/png;base64,")

        # 编辑
        edited = _parse(await bridge.edit_post(post_id, "改过的内容"))
        assert edited["ok"] is True
        assert edited["data"]["post"]["content"] == "改过的内容"
        assert state.requests[-1]["method"] == "PATCH"
        assert state.requests[-1]["path"] == f"/v1/feed/{post_id}"
        assert state.requests[-1]["body"] == {"content": "改过的内容"}

        # 点赞 / 取消赞
        liked = _parse(await bridge.like_post(post_id, True))
        assert liked["ok"] is True
        assert state.requests[-1]["method"] == "POST"
        assert state.requests[-1]["path"] == f"/v1/feed/{post_id}/like"
        unliked = _parse(await bridge.like_post(post_id, False))
        assert unliked["ok"] is True
        assert state.requests[-1]["method"] == "DELETE"
        assert state.requests[-1]["path"] == f"/v1/feed/{post_id}/like"

        # 评论 / 回复
        comment = _parse(await bridge.comment_post(post_id, "评论一下"))
        assert comment["ok"] is True
        comment_id = comment["data"]["comment"]["comment_id"]
        assert state.requests[-1]["path"] == f"/v1/feed/{post_id}/comments"
        reply = _parse(
            await bridge.comment_post(post_id, "回复一下", parent_id=comment_id)
        )
        assert reply["ok"] is True
        assert state.requests[-1]["body"] == {
            "content": "回复一下",
            "parentId": comment_id,
        }

        # 删除评论
        deleted_comment = _parse(await bridge.delete_comment(comment_id))
        assert deleted_comment["ok"] is True
        assert state.requests[-1]["method"] == "DELETE"
        assert state.requests[-1]["path"] == f"/v1/comments/{comment_id}"

        # 删除动态
        deleted = _parse(await bridge.delete_post(post_id))
        assert deleted["ok"] is True
        assert post_id not in state.posts
    finally:
        await bridge.close()


@pytest.mark.asyncio
async def test_publish_validation(plugin_modules, mock_server):
    _, base_url, _ = mock_server
    bridge = _make_bridge(plugin_modules, base_url)
    try:
        empty = _parse(await bridge.publish_post(content="  "))
        assert empty["ok"] is False
        assert empty["error"]["code"] == "validation"
        too_many = _parse(
            await bridge.publish_post(
                content="x",
                image_urls=[f"https://example.com/{i}.png" for i in range(10)],
            )
        )
        assert too_many["ok"] is False
        bad_scheme = _parse(
            await bridge.publish_post(content="x", image_urls=["file:///tmp/a.png"])
        )
        assert bad_scheme["ok"] is False
    finally:
        await bridge.close()


@pytest.mark.asyncio
async def test_edit_without_images_preserves_media(plugin_modules, mock_server):
    state, base_url, _ = mock_server
    post = state.add_post(origin="local", author_kind="instance", author_id=INSTANCE_ID)
    bridge = _make_bridge(plugin_modules, base_url)
    try:
        result = _parse(await bridge.edit_post(post["id"], "仅改文本"))
        assert result["ok"] is True
        assert state.requests[-1]["body"] == {"content": "仅改文本"}
        # 传入空列表表示清空图片
        result = _parse(await bridge.edit_post(post["id"], "清空图片", image_urls=[]))
        assert result["ok"] is True
        assert state.requests[-1]["body"] == {"content": "清空图片", "media": []}
    finally:
        await bridge.close()


@pytest.mark.asyncio
async def test_read_only_and_forbidden_are_friendly(plugin_modules, mock_server):
    state, base_url, _ = mock_server
    qzone = state.add_post(origin="qzone", author_kind="qzone", author_id="10001")
    other = state.add_post(
        origin="local", author_kind="instance", author_id="other-inst"
    )
    bridge = _make_bridge(plugin_modules, base_url)
    try:
        for coro in (
            bridge.like_post(qzone["id"], True),
            bridge.edit_post(qzone["id"], "x"),
            bridge.delete_post(qzone["id"]),
            bridge.comment_post(qzone["id"], "x"),
        ):
            result = _parse(await coro)
            assert result["ok"] is False
            assert result["error"]["code"] == "read_only"
            assert "只读" in result["error"]["message"]

        result = _parse(await bridge.edit_post(other["id"], "x"))
        assert result["ok"] is False
        assert result["error"]["code"] == "forbidden"
        result = _parse(await bridge.delete_post(other["id"]))
        assert result["ok"] is False
        assert result["error"]["code"] == "forbidden"
    finally:
        await bridge.close()


@pytest.mark.asyncio
async def test_unauthorized_token_message(plugin_modules, mock_server):
    _, base_url, _ = mock_server
    bridge = _make_bridge(plugin_modules, base_url, token="bad-token-xyz")
    try:
        result = _parse(await bridge.view_feed(target="public"))
        assert result["ok"] is False
        assert result["error"]["code"] == "unauthorized"
        assert "bad-token-xyz" not in json.dumps(result, ensure_ascii=False)
    finally:
        await bridge.close()


@pytest.mark.asyncio
async def test_missing_config_returns_config_error(plugin_modules):
    bridge = plugin_modules.bridge.DynamicBridge(None, "instance_token 未配置")
    result = _parse(await bridge.view_feed(target="public"))
    assert result["ok"] is False
    assert result["error"]["code"] == "config"


@pytest.mark.asyncio
async def test_like_accepts_string_bool(plugin_modules, mock_server):
    state, base_url, _ = mock_server
    post = state.add_post(origin="local", author_kind="instance", author_id=INSTANCE_ID)
    bridge = _make_bridge(plugin_modules, base_url)
    try:
        result = _parse(await bridge.like_post(post["id"], "true"))
        assert result["ok"] is True
        assert result["data"]["liked"] is True
        result = _parse(await bridge.like_post(post["id"], "false"))
        assert result["ok"] is True
        assert result["data"]["liked"] is False
        result = _parse(await bridge.like_post(post["id"], "maybe"))
        assert result["ok"] is False
    finally:
        await bridge.close()


@pytest.mark.asyncio
async def test_comment_requires_content(plugin_modules, mock_server):
    state, base_url, _ = mock_server
    post = state.add_post(origin="local", author_kind="instance", author_id=INSTANCE_ID)
    bridge = _make_bridge(plugin_modules, base_url)
    try:
        result = _parse(await bridge.comment_post(post["id"], "   "))
        assert result["ok"] is False
        assert result["error"]["code"] == "validation"
    finally:
        await bridge.close()
