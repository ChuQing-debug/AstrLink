/**
 * 全局原生右键菜单屏蔽（桌面 WebView2 默认右键菜单，如刷新/另存为/检查等）：
 * 在 document 捕获阶段统一阻止 contextmenu 的默认行为。应用内 shadcn context-menu
 * （Base UI ContextMenuTrigger）在自身 onContextMenu 中响应并弹出自定义菜单，不依赖
 * 默认行为，因此不受影响。
 */
export type ContextMenuEventLike = { preventDefault: () => void };

export type ContextMenuEventTargetLike = {
  addEventListener: (
    type: 'contextmenu',
    listener: (event: ContextMenuEventLike) => void,
    capture: boolean,
  ) => void;
  removeEventListener: (
    type: 'contextmenu',
    listener: (event: ContextMenuEventLike) => void,
    capture: boolean,
  ) => void;
};

export function installNativeContextMenuBlocker(target: ContextMenuEventTargetLike): () => void {
  const listener = (event: ContextMenuEventLike): void => {
    event.preventDefault();
  };
  target.addEventListener('contextmenu', listener, true);
  return () => target.removeEventListener('contextmenu', listener, true);
}
