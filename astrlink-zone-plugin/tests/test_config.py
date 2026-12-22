"""配置校验单元测试。"""

from __future__ import annotations

import pytest


def test_load_config_ok(plugin_modules, base_config):
    cfg = plugin_modules.config.load_config(base_config)
    assert cfg.astrlink_base_url == "http://127.0.0.1:18765"
    assert cfg.instance_id == "inst-test-001"
    assert cfg.instance_token == "tok-super-secret-value-9f3a7c"
    assert cfg.heartbeat_interval_sec == 60
    assert cfg.request_timeout_sec == 5


def test_load_config_defaults(plugin_modules):
    cfg = plugin_modules.config.load_config(
        {"instance_id": "i", "instance_token": "t"}
    )
    assert cfg.astrlink_base_url == "http://127.0.0.1:18765"
    assert cfg.heartbeat_interval_sec == 60
    assert cfg.request_timeout_sec == 15


@pytest.mark.parametrize(
    "base_url",
    [
        "ftp://127.0.0.1:18765",
        "127.0.0.1:18765",
        "http://",
        "http://user:pass@127.0.0.1:18765",
        "http://127.0.0.1:18765/?x=1",
        "http://127.0.0.1:18765/#frag",
        "http://127.0.0.1:99999",
        "http://127.0.0.1:18765/path with space",
    ],
)
def test_invalid_base_url(plugin_modules, base_config, base_url):
    base_config["astrlink_base_url"] = base_url
    with pytest.raises(plugin_modules.config.ConfigError):
        plugin_modules.config.load_config(base_config)


def test_base_url_trailing_slash_normalized(plugin_modules, base_config):
    base_config["astrlink_base_url"] = "http://127.0.0.1:18765/"
    cfg = plugin_modules.config.load_config(base_config)
    assert cfg.astrlink_base_url == "http://127.0.0.1:18765"


def test_https_base_url_allowed(plugin_modules, base_config):
    base_config["astrlink_base_url"] = "https://feed.example.com"
    cfg = plugin_modules.config.load_config(base_config)
    assert cfg.astrlink_base_url == "https://feed.example.com"


@pytest.mark.parametrize("field", ["instance_id", "instance_token"])
def test_missing_required_fields(plugin_modules, base_config, field):
    base_config[field] = "   "
    with pytest.raises(plugin_modules.config.ConfigError):
        plugin_modules.config.load_config(base_config)


@pytest.mark.parametrize("value", [9, 0, -5])
def test_heartbeat_minimum(plugin_modules, base_config, value):
    base_config["heartbeat_interval_sec"] = value
    with pytest.raises(plugin_modules.config.ConfigError):
        plugin_modules.config.load_config(base_config)


@pytest.mark.parametrize("value", [2, 61, 100])
def test_timeout_range(plugin_modules, base_config, value):
    base_config["request_timeout_sec"] = value
    with pytest.raises(plugin_modules.config.ConfigError):
        plugin_modules.config.load_config(base_config)


def test_non_integer_values(plugin_modules, base_config):
    base_config["heartbeat_interval_sec"] = "abc"
    with pytest.raises(plugin_modules.config.ConfigError):
        plugin_modules.config.load_config(base_config)
    base_config["heartbeat_interval_sec"] = True
    with pytest.raises(plugin_modules.config.ConfigError):
        plugin_modules.config.load_config(base_config)


def test_config_error_never_contains_token(plugin_modules, base_config):
    base_config["astrlink_base_url"] = "ftp://bad"
    with pytest.raises(plugin_modules.config.ConfigError) as excinfo:
        plugin_modules.config.load_config(base_config)
    assert base_config["instance_token"] not in str(excinfo.value)
