/**
 * 原生右键菜单屏蔽（桌面 WebView2 默认右键菜单，如刷新/另存为/检查等）：
 * 实例管理与设置界面不提供自定义右键菜单，统一在容器上阻止默认菜单弹出。
 */
export function blockNativeContextMenu(event: { preventDefault: () => void }): void {
  event.preventDefault();
}
