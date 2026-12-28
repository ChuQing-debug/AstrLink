"""HTTP 客户端单元/集成测试：鉴权头、错误映射、重定向拒绝、图片下载。"""

from __future__ import annotations

import base64

import pytest
from conftest import INSTANCE_ID, INSTANCE_TOKEN


def _client(plugin_modules, base_url, token=INSTANCE_TOKEN):
    cfg = plugin_modules.config.load_config(
        {
            "astrlink_base_url": base_url,
            "instance_id": INSTANCE_ID,
            "instance_token": token,
            "request_timeout_sec": 5,
        }
    )
    return plugin_modules.client.AstrLinkClient(cfg)


@pytest.mark.asyncio
async def test_health_no_auth(plugin_modules, mock_server):
    state, base_url, _ = mock_server
    client = _client(plugin_modules, base_url)
    try:
        data = await client.health()
        assert data["port"]
        assert state.requests == []  # health 不要求鉴权
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_heartbeat_sends_bearer_token(plugin_modules, mock_server):
    state, base_url, _ = mock_server
    client = _client(plugin_modules, base_url)
    try:
        await client.heartbeat("0.1.0")
    finally:
        await client.close()
    assert state.heartbeats
    assert state.requests[-1]["headers"]["Authorization"] == f"Bearer {INSTANCE_TOKEN}"
    assert state.requests[-1]["headers"]["Content-Type"] == "application/json"


@pytest.mark.asyncio
async def test_invalid_token_maps_to_unauthorized(plugin_modules, mock_server):
    _, base_url, _ = mock_server
    client = _client(plugin_modules, base_url, token="wrong-token")
    try:
        with pytest.raises(plugin_modules.client.FeedClientError) as excinfo:
            await client.list_feed(view="public")
    finally:
        await client.close()
    err = excinfo.value
    assert err.code == "unauthorized"
    assert err.status == 401
    assert "令牌" in err.message
    assert "wrong-token" not in err.message


@pytest.mark.asyncio
async def test_token_not_in_error_message(plugin_modules, mock_server):
    _, base_url, _ = mock_server
    client = _client(plugin_modules, base_url)
    try:
        # 401 响应体包含的 message 不得包含 token
        err_msg = None
        try:
            await client.request("GET", "/legacy/status")
        except plugin_modules.client.FeedClientError as exc:
            err_msg = exc.message
        assert err_msg is not None
        assert INSTANCE_TOKEN not in err_msg
        assert "123456" not in err_msg
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_redirect_is_not_followed(plugin_modules, mock_server):
    _, base_url, _ = mock_server
    client = _client(plugin_modules, base_url)
    try:
        with pytest.raises(plugin_modules.client.FeedClientError) as excinfo:
            await client.request("GET", "/redirect-api", auth=False)
    finally:
        await client.close()
    assert excinfo.value.code == "network"
    assert "重定向" in excinfo.value.message


@pytest.mark.asyncio
async def test_connection_refused(plugin_modules):
    # 未监听的端口
    client = _client(plugin_modules, "http://127.0.0.1:9")
    try:
        with pytest.raises(plugin_modules.client.FeedClientError) as excinfo:
            await client.list_feed(view="public")
    finally:
        await client.close()
    assert excinfo.value.code == "network"


@pytest.mark.asyncio
async def test_error_mapping_read_only(plugin_modules, mock_server):
    state, base_url, _ = mock_server
    qzone = state.add_post(origin="qzone", author_kind="qzone", author_id="10001")
    client = _client(plugin_modules, base_url)
    calls = [
        lambda: client.like_post(qzone["id"]),
        lambda: client.unlike_post(qzone["id"]),
        lambda: client.edit_post(qzone["id"], "x"),
        lambda: client.delete_post(qzone["id"]),
        lambda: client.create_comment(qzone["id"], "hi"),
    ]
    try:
        for call in calls:
            with pytest.raises(plugin_modules.client.FeedClientError) as excinfo:
                await call()
            assert excinfo.value.code == "read_only"
            assert excinfo.value.status == 403
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_plain_text_and_nested_error_bodies(plugin_modules, mock_server):
    """后端错误 body 可能是纯文本或嵌套 error 对象；只读与 403 都必须映射正确。"""
    _, base_url, _ = mock_server
    client = _client(plugin_modules, base_url)
    try:
        for path, expected in (
            ("/plain/read-only", "read_only"),
            ("/plain/code-only", "read_only"),
            ("/nested/error", "read_only"),
            ("/plain/forbidden", "forbidden"),
            ("/error/500", "internal"),
        ):
            with pytest.raises(plugin_modules.client.FeedClientError) as excinfo:
                await client.request("GET", path)
            assert excinfo.value.code == expected, path
        with pytest.raises(plugin_modules.client.FeedClientError) as excinfo:
            await client.request("GET", "/plain/read-only")
        assert "只读" in excinfo.value.message
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_error_mapping_not_found_validation_forbidden(
    plugin_modules, mock_server
):
    state, base_url, _ = mock_server
    other = state.add_post(
        origin="local", author_kind="instance", author_id="other-inst"
    )
    client = _client(plugin_modules, base_url)
    try:
        with pytest.raises(plugin_modules.client.FeedClientError) as excinfo:
            await client.get_post("missing-post")
        assert excinfo.value.code == "not_found"

        with pytest.raises(plugin_modules.client.FeedClientError) as excinfo:
            await client.edit_post(other["id"], "x")
        assert excinfo.value.code == "forbidden"

        with pytest.raises(plugin_modules.client.FeedClientError) as excinfo:
            await client.create_comment(other["id"], "")
        assert excinfo.value.code == "validation"
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_validate_image_urls(plugin_modules):
    validate = plugin_modules.client.validate_image_urls
    assert validate(None) == []
    assert validate(["https://a.example/x.png"]) == ["https://a.example/x.png"]
    with pytest.raises(plugin_modules.client.FeedClientError):
        validate(["ftp://a.example/x.png"])
    with pytest.raises(plugin_modules.client.FeedClientError):
        validate([f"https://a.example/{i}.png" for i in range(10)])
    with pytest.raises(plugin_modules.client.FeedClientError):
        validate([""])


@pytest.mark.asyncio
async def test_download_image_as_data_url(plugin_modules, mock_server, monkeypatch):
    _, base_url, _ = mock_server
    # 生产代码默认拦截回环地址；本用例测下载/重定向/大小限制时仅对本地 mock 跳过公网校验
    async def _allow_mock(_url: str) -> None:
        return None
    monkeypatch.setattr(plugin_modules.client, "_ensure_public_image_url", _allow_mock)
    client = _client(plugin_modules, base_url)
    try:
        data_url = await client.download_image_as_data_url(f"{base_url}/images/png")
        assert data_url.startswith("data:image/png;base64,")
        raw = base64.b64decode(data_url.split(",", 1)[1])
        assert raw.startswith(b"\x89PNG")

        # 重定向到同源图片
        redirected = await client.download_image_as_data_url(
            f"{base_url}/images/redirect"
        )
        assert redirected.startswith("data:image/png;base64,")

        # 超过 2MB 拒绝
        with pytest.raises(plugin_modules.client.FeedClientError) as excinfo:
            await client.download_image_as_data_url(f"{base_url}/images/big")
        assert excinfo.value.code == "validation"
        assert "2MB" in excinfo.value.message

        # HTTP 错误
        with pytest.raises(plugin_modules.client.FeedClientError):
            await client.download_image_as_data_url(f"{base_url}/images/error")

        # 非 http/https 拒绝
        with pytest.raises(plugin_modules.client.FeedClientError):
            await client.download_image_as_data_url("file:///etc/passwd")
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_image_url_blocks_private_hosts_and_spoofed_mime(plugin_modules):
    client = _client(plugin_modules, "http://127.0.0.1:9")
    try:
        for bad in (
            "http://127.0.0.1/a.png",
            "http://localhost/a.png",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/a.png",
            "http://[::1]/a.png",
            "https://user:pass@example.com/a.png",
        ):
            with pytest.raises(plugin_modules.client.FeedClientError):
                plugin_modules.client.validate_image_urls([bad])
            with pytest.raises(plugin_modules.client.FeedClientError):
                await client.download_image_as_data_url(bad)
        for malformed in (
            "http://example.com:abc/a.png",
            "http://example.com:99999/a.png",
            "http://[bad/a.png",
        ):
            with pytest.raises(plugin_modules.client.FeedClientError) as excinfo:
                plugin_modules.client.validate_image_urls([malformed])
            assert excinfo.value.code == "validation"
            with pytest.raises(plugin_modules.client.FeedClientError) as excinfo:
                await client.download_image_as_data_url(malformed)
            assert excinfo.value.code == "validation"
        with pytest.raises(plugin_modules.client.FeedClientError):
            plugin_modules.client._sniff_image_mime(b"<html>not image</html>", "image/png")
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_media_get(plugin_modules, mock_server):
    _, base_url, _ = mock_server
    client = _client(plugin_modules, base_url)
    try:
        raw, mime = await client.get_media("media-1")
        assert raw.startswith(b"\x89PNG")
        assert mime == "image/png"
        with pytest.raises(plugin_modules.client.FeedClientError) as excinfo:
            await client.get_media("missing")
        assert excinfo.value.code == "not_found"
    finally:
        await client.close()
