// test-qa GUI 脚手架共享库：bootstrap 浏览器 + 截图保存助手（由 node REPL eval 执行）
// 截图输出目录经环境变量 ASTRLINK_SHOT_DIR 注入，缺省落仓库 .diagnostic/（已 gitignore）。
export async function setup() {
  const browserPluginRoot =
    process.env.ZCODE_PLUGIN_ROOT ?? process.env.CLAUDE_PLUGIN_ROOT;
  const { join, resolve } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const browserClientUrl = pathToFileURL(
    join(browserPluginRoot, 'scripts', 'browser-client.mjs'),
  ).href;
  const { setupBrowserRuntime } = await import(browserClientUrl);
  await setupBrowserRuntime({ globals: globalThis });
  const browser = await agent.browsers.getForUrl('http://localhost:1420/');
  const fs = await import('node:fs/promises');
  const shotDir =
    process.env.ASTRLINK_SHOT_DIR ?? resolve('.diagnostic', 'shots');
  await fs.mkdir(shotDir, { recursive: true });
  const saveShot = async (name, bytes) => {
    const p = join(shotDir, name);
    await fs.writeFile(p, Buffer.from(bytes));
    return p;
  };
  const getTab = async () => {
    const tabs = await browser.tabs.list();
    const info = tabs.find((t) => t.url && t.url.includes('localhost:1420'));
    if (!info) throw new Error('localhost:1420 标签页不存在');
    return browser.tabs.get(info.id);
  };
  return { browser, saveShot, getTab };
}
