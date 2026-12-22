"""插件生命周期、工具注册与安全边界测试。"""

from __future__ import annotations

import asyncio
import json
import logging
import sys

import pytest
from conftest import INSTANCE_ID, INSTANCE_TOKEN


@pytest.mark.asyncio
async def test_initialize_and_terminate_heartbeat(plugin_modules, mock_server):
    state, base_url, _ = mock_server
    Plugin = plugin_modules.main.AstrLinkZonePlugin
    context = sys.modules["astrbot.api.star"].Context()
    plugin = Plugin(
        context,
        {
            "astrlink_base_url": base_url,
            "instance_id": INSTANCE_ID,
            "instance_token": INSTANCE_TOKEN,
            "heartbeat_interval_sec": 10,
            "request_timeout_sec": 5,
        },
    )
    await plugin.initialize()
    try:
        for _ in range(50):
            if state.heartbeats:
                break
            await asyncio.sleep(0.05)
        assert state.heartbeats, "心跳未上报"
        assert (
            state.heartbeats[0].get("pluginVersion")
            == plugin_modules.main.PLUGIN_VERSION
        )
        assert (
            state.requests[-1]["headers"]["Authorization"] == f"Bearer {INSTANCE_TOKEN}"
        )
    finally:
        await plugin.terminate()
    assert plugin._heartbeat_task is None


@pytest.mark.asyncio
async def test_initialize_with_bad_config_does_not_raise(plugin_modules):
    Plugin = plugin_modules.main.AstrLinkZonePlugin
    context = sys.modules["astrbot.api.star"].Context()
    plugin = Plugin(
        context,
        {"astrlink_base_url": "ftp://bad", "instance_id": "", "instance_token": ""},
    )
    await plugin.initialize()
    try:
        assert plugin._heartbeat_task is None
        result = json.loads(await plugin.llm_view_feed(object(), target="public"))
        assert result["ok"] is False
        assert result["error"]["code"] == "config"
    finally:
        await plugin.terminate()


@pytest.mark.asyncio
async def test_unreachable_service_logs_warning_without_token(plugin_modules, caplog):
    Plugin = plugin_modules.main.AstrLinkZonePlugin
    context = sys.modules["astrbot.api.star"].Context()
    plugin = Plugin(
        context,
        {
            "astrlink_base_url": "http://127.0.0.1:9",
            "instance_id": INSTANCE_ID,
            "instance_token": INSTANCE_TOKEN,
            "heartbeat_interval_sec": 10,
            "request_timeout_sec": 3,
        },
    )
    with caplog.at_level(logging.DEBUG, logger="astrbot.test"):
        await plugin.initialize()
        try:
            for _ in range(60):
                if plugin._heartbeat_ok is False:
                    break
                await asyncio.sleep(0.05)
            assert plugin._heartbeat_ok is False
        finally:
            await plugin.terminate()
    joined = "\n".join(record.getMessage() for record in caplog.records)
    assert INSTANCE_TOKEN not in joined
    assert "无法连接 AstrLink" in joined or "心跳" in joined


@pytest.mark.asyncio
async def test_llm_tool_methods_call_bridge(plugin_modules, mock_server):
    state, base_url, _ = mock_server
    post = state.add_post(
        origin="local", author_kind="instance", author_id=INSTANCE_ID, content="hi"
    )
    Plugin = plugin_modules.main.AstrLinkZonePlugin
    context = sys.modules["astrbot.api.star"].Context()
    plugin = Plugin(
        context,
        {
            "astrlink_base_url": base_url,
            "instance_id": INSTANCE_ID,
            "instance_token": INSTANCE_TOKEN,
            "request_timeout_sec": 5,
        },
    )
    try:
        event = object()
        listing = json.loads(await plugin.llm_view_feed(event, target="self"))
        assert listing["ok"] is True
        detail = json.loads(await plugin.llm_view_post(event, post_id=post["id"]))
        assert detail["ok"] is True
        published = json.loads(await plugin.llm_publish_post(event, content="new"))
        assert published["ok"] is True
        new_id = published["data"]["post"]["post_id"]
        edited = json.loads(
            await plugin.llm_edit_post(event, post_id=new_id, content="edited")
        )
        assert edited["ok"] is True
        liked = json.loads(
            await plugin.llm_like_post(event, post_id=new_id, liked=True)
        )
        assert liked["ok"] is True
        commented = json.loads(
            await plugin.llm_comment_post(event, post_id=new_id, content="c")
        )
        assert commented["ok"] is True
        cid = commented["data"]["comment"]["comment_id"]
        deleted_comment = json.loads(
            await plugin.llm_delete_comment(event, comment_id=cid)
        )
        assert deleted_comment["ok"] is True
        deleted = json.loads(await plugin.llm_delete_post(event, post_id=new_id))
        assert deleted["ok"] is True
    finally:
        await plugin.terminate()


def test_plugin_registers_exactly_eight_llm_tools(plugin_modules):
    Plugin = plugin_modules.main.AstrLinkZonePlugin
    tools = {
        name: getattr(Plugin, name)
        for name in dir(Plugin)
        if name.startswith("llm_") and hasattr(getattr(Plugin, name), "_llm_tool_name")
    }
    assert len(tools) == 8
    names = {fn._llm_tool_name for fn in tools.values()}
    assert names == {
        "astrlink_view_feed",
        "astrlink_view_post",
        "astrlink_publish_post",
        "astrlink_edit_post",
        "astrlink_delete_post",
        "astrlink_like_post",
        "astrlink_comment_post",
        "astrlink_delete_comment",
    }
    # 工具描述必须写明只读边界
    for fn in tools.values():
        doc = fn.__doc__ or ""
        assert "只读" in doc, fn.__name__
        assert "QQ空间" in doc or "QQ 空间" in doc, fn.__name__


def test_plugin_has_no_forbidden_integrations():
    """静态检查（AST）：无 Qzone/OneBot/Cookie/Web API/命令注册。"""
    import ast
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    sources = [root / "main.py", *sorted((root / "core").glob("*.py"))]
    forbidden_names = {
        "get_cookies",
        "register_web_api",
        "call_action",
        "get_client",
        "filter_command",
    }
    forbidden_attrs = {"command", "register_web_api", "get_cookies", "call_action"}
    forbidden_strings = ("qzone.qq.com", "user.qzone", "ic2.qzone", "taotao.qq.com")

    for path in sources:
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        # 跳过模块/类/函数 docstring 字符串常量
        docstring_nodes = set()
        for node in ast.walk(tree):
            if (
                isinstance(
                    node,
                    (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef),
                )
                and node.body
                and isinstance(node.body[0], ast.Expr)
                and isinstance(node.body[0].value, ast.Constant)
            ):
                docstring_nodes.add(id(node.body[0].value))
        for node in ast.walk(tree):
            if isinstance(node, ast.Name):
                assert node.id not in forbidden_names, f"{path.name}: 发现 {node.id}"
            elif isinstance(node, ast.Attribute):
                assert node.attr not in forbidden_attrs, (
                    f"{path.name}: 发现 .{node.attr}"
                )
            elif isinstance(node, ast.Constant) and isinstance(node.value, str):
                if id(node) in docstring_nodes:
                    continue
                lowered = node.value.lower()
                for marker in forbidden_strings:
                    assert marker not in lowered, f"{path.name}: 发现外部域名 {marker}"
                assert "get_cookies" not in lowered, f"{path.name}: 发现 get_cookies"
    # 配置 schema 中不出现外部域名
    schema = (root / "_conf_schema.json").read_text(encoding="utf-8")
    assert "qzone.qq.com" not in schema


def test_tool_docstrings_match_signatures():
    """AstrBot 从 docstring 的 Args 段解析工具参数；参数名/类型必须与函数签名一致。"""
    import inspect
    import re

    import docstring_parser
    from conftest import PACKAGE_NAME

    Plugin = sys.modules[f"{PACKAGE_NAME}.main"].AstrLinkZonePlugin
    supported = {"string", "number", "object", "array", "boolean"}
    py_to_json = {
        "int": "number",
        "float": "number",
        "bool": "boolean",
        "str": "string",
        "dict": "object",
        "list": "array",
    }

    tools = [
        name
        for name in dir(Plugin)
        if name.startswith("llm_") and hasattr(getattr(Plugin, name), "_llm_tool_name")
    ]
    assert tools
    for method_name in tools:
        fn = getattr(Plugin, method_name)
        doc = docstring_parser.parse(fn.__doc__ or "")
        params = [p for p in doc.params]
        doc_names = [p.arg_name for p in params]
        sig = inspect.signature(fn)
        sig_params = [
            p.name
            for p in list(sig.parameters.values())[2:]  # 跳过 self, event
        ]
        assert doc_names == sig_params, (
            f"{method_name}: docstring 参数 {doc_names} != 签名 {sig_params}"
        )
        for param in params:
            assert param.type_name, f"{method_name}.{param.arg_name} 缺少类型注释"
            match = re.match(r"(\w+)\[(\w+)\]", param.type_name)
            type_name = match.group(1) if match else param.type_name
            sub_type = match.group(2) if match else None
            mapped = py_to_json.get(type_name, type_name)
            assert mapped in supported, (
                f"{method_name}.{param.arg_name} 类型不受支持: {param.type_name}"
            )
            if sub_type:
                assert py_to_json.get(sub_type, sub_type) in supported
            assert param.description, f"{method_name}.{param.arg_name} 缺少参数说明"
        assert doc.description and len(doc.description.strip()) > 10, (
            f"{method_name} 缺少工具描述"
        )
        # 有默认值的可选参数必须在 docstring 中标注“可选”
        for p in list(sig.parameters.values())[2:]:
            if p.default is not inspect.Parameter.empty and p.default not in (None, ""):
                entry = next(x for x in params if x.arg_name == p.name)
                assert "可选" in (entry.description or ""), (
                    f"{method_name}.{p.name} 应标注可选"
                )


def test_metadata_yaml_required_fields():
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    text = (root / "metadata.yaml").read_text(encoding="utf-8")
    fields = {}
    for line in text.splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        key, _, value = line.partition(":")
        fields[key.strip()] = value.strip().strip('"').strip("'")
    for required in ("name", "desc", "version", "author"):
        assert fields.get(required), f"metadata.yaml 缺少 {required}"
    assert fields["name"] == "astrbot_plugin_astrlink_zone"
    assert fields["name"].isidentifier(), "name 必须是合法 Python 标识符"
    assert fields["display_name"] == "AstrLink 动态流"
    assert fields["repo"].startswith("https://")
    assert fields["astrbot_version"]


def test_config_schema_declares_required_fields():
    from pathlib import Path

    root = Path(__file__).resolve().parents[1]
    schema = json.loads((root / "_conf_schema.json").read_text(encoding="utf-8"))
    assert set(schema) == {
        "astrlink_base_url",
        "instance_id",
        "instance_token",
        "heartbeat_interval_sec",
        "request_timeout_sec",
    }
    assert schema["astrlink_base_url"]["default"] == "http://127.0.0.1:18765"
    assert schema["instance_token"]["secret"] is True
    assert schema["heartbeat_interval_sec"]["default"] == 60
    assert schema["heartbeat_interval_sec"]["slider"]["min"] >= 10
    assert schema["request_timeout_sec"]["default"] == 15
    assert schema["request_timeout_sec"]["slider"]["min"] == 3
    assert schema["request_timeout_sec"]["slider"]["max"] == 60
