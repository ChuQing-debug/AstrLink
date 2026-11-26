/**
 * toast store 单测（src/lib/toast.ts，真定时器——vitest testTimeout 已放宽至 20s）：
 * - success/info 3 秒自动清除；error 4.2 秒自动清除——均在时限两侧断言（清除前仍在、
 *   清除后消失），error 用例额外证明其存活越过 3 秒（未误用常规时限）；
 * - dismiss 幂等：手动移除立即生效；同一 id 双触发/未知 id 均无害；手动关闭后自动定时器
 *   到点不"复活"该条也不误伤共存条目。
 * 模块级 store（zustand）跨用例共享：每条 push 均等待其定时器到点或手动清除后再收尾，
 * 避免残留定时器在后续用例中途改写状态。命令式 toast() 入口一并覆盖。
 */
import { describe, expect, it } from 'vitest';

import { toast, useToastStore } from '@/lib/toast';

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 当前 toast id 列表（保持入栈顺序） */
function ids(): number[] {
  return useToastStore.getState().toasts.map((t) => t.id);
}

describe('toast 自动清除时长（真定时器）', () => {
  it('success 3 秒自动清除：3 秒内仍在，越限后消失', async () => {
    useToastStore.getState().push('success', '成功提示');
    const id = ids().at(-1)!;
    expect(ids()).toContain(id);

    await sleep(2200);
    expect(ids()).toContain(id); // 3s 内不清除（800ms 余量）

    await sleep(1300); // 累计 ~3.5s
    expect(ids()).not.toContain(id);
  });

  it('error 4.2 秒自动清除：3.4 秒时仍在（未误用 3s 常规时限），越限后消失', async () => {
    useToastStore.getState().push('error', '错误提示');
    const id = ids().at(-1)!;

    await sleep(3400);
    expect(ids()).toContain(id); // 4.2s 内不清除（800ms 余量；若误用 3s 时限此刻必失败）

    await sleep(1400); // 累计 ~4.8s
    expect(ids()).not.toContain(id);
  });
});

describe('dismiss：手动清除与幂等', () => {
  it('手动 dismiss 立即移除；同 id 双触发/未知 id 无害；自动定时器到点不复活', async () => {
    useToastStore.getState().push('info', '手动关闭');
    const id = ids().at(-1)!;

    useToastStore.getState().dismiss(id);
    expect(ids()).not.toContain(id);

    expect(() => useToastStore.getState().dismiss(id)).not.toThrow(); // 双触发幂等
    expect(() => useToastStore.getState().dismiss(999_999_999)).not.toThrow(); // 未知 id 无害
    expect(ids()).not.toContain(id);

    await sleep(3300); // 原 3s 自动定时器已过点
    expect(ids()).not.toContain(id); // 不"复活"
  });

  it('命令式 toast() 等价 push：info 3 秒清除且不误伤共存 error；error 4.2 秒清除', async () => {
    toast('info', '命令式入口');
    useToastStore.getState().push('error', '共存错误');
    const infoId = ids().at(-2)!;
    const errId = ids().at(-1)!;

    await sleep(2200);
    expect(ids()).toContain(errId); // error 不受 info 的 3s 定时影响
    expect(ids()).toContain(infoId);

    await sleep(1300); // info 累计 ~3.5s
    expect(ids()).not.toContain(infoId);
    expect(ids()).toContain(errId); // 分条清除，互不误伤

    await sleep(1400); // error 累计 ~4.8s
    expect(ids()).not.toContain(errId);
  }, 20_000); // 真定时器累计 ~4.9s，显式放宽超时防负载 flake（曾实测 4937ms 逼近 5s 默认线）
});
