/**
 * 全局原生右键菜单屏蔽单测：
 * - 安装后在目标事件源上以捕获阶段注册 contextmenu 监听；
 * - contextmenu 事件被 preventDefault（WebView2 原生菜单不再弹出）；
 * - 卸载函数按同一监听器与捕获标志移除监听；
 * - 卸载后事件不再被拦截。
 */
import { describe, expect, it, vi } from 'vitest';

import {
  installNativeContextMenuBlocker,
  type ContextMenuEventLike,
  type ContextMenuEventTargetLike,
} from '@/lib/native-context-menu';

/** 最小事件源：记录注册的监听器与捕获标志，emit 时按注册顺序调用 */
function makeTarget() {
  const listeners: Array<{ type: string; listener: (event: ContextMenuEventLike) => void; capture: boolean }> = [];
  const target: ContextMenuEventTargetLike = {
    addEventListener(type, listener, capture) {
      listeners.push({ type, listener, capture });
    },
    removeEventListener(type, listener, capture) {
      const index = listeners.findIndex(
        (item) => item.type === type && item.listener === listener && item.capture === capture,
      );
      if (index >= 0) listeners.splice(index, 1);
    },
  };
  return { target, listeners };
}

describe('installNativeContextMenuBlocker', () => {
  it('以捕获阶段注册 contextmenu 监听并拦截默认菜单', () => {
    const { target, listeners } = makeTarget();
    const uninstall = installNativeContextMenuBlocker(target);

    expect(listeners).toHaveLength(1);
    expect(listeners[0]).toMatchObject({ type: 'contextmenu', capture: true });

    const event = { preventDefault: vi.fn() };
    listeners[0].listener(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);

    uninstall();
  });

  it('卸载后移除监听，事件不再被拦截', () => {
    const { target, listeners } = makeTarget();
    const uninstall = installNativeContextMenuBlocker(target);
    expect(listeners).toHaveLength(1);

    uninstall();
    expect(listeners).toHaveLength(0);

    const event = { preventDefault: vi.fn() };
    for (const item of listeners) item.listener(event);
    expect(event.preventDefault).not.toHaveBeenCalled();
  });

  it('重复安装各自独立卸载（幂等保护：卸载只移除自己的监听）', () => {
    const { target, listeners } = makeTarget();
    const first = installNativeContextMenuBlocker(target);
    const second = installNativeContextMenuBlocker(target);
    expect(listeners).toHaveLength(2);

    first();
    expect(listeners).toHaveLength(1);

    const event = { preventDefault: vi.fn() };
    listeners[0].listener(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);

    second();
    expect(listeners).toHaveLength(0);
  });
});
