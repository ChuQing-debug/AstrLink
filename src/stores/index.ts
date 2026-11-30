/**
 * stores barrel：统一出口 + initStores（服务层事件到 store 的接线，应用启动时调用一次）。
 *
 * frontend-dev 使用要点：
 * 1. 应用入口（main.tsx 或 App 挂载前）调用 `initStores()`；
 * 2. 会话数据读 useSessionStore（聚合全实例视图），发消息走 sendText/sendMessage（勿绕过 services 直写）；
 * 3. 联系人数据读 useContactStore（聚合全实例好友/群，persona 置头条目由服务层合成），
 *    显示名解析用 contactStore 的 resolveContactDisplay 纯函数；
 * 4. 连接时机属 UI 决策：页面调用 connectionStore.connect，connected 后会话列表自动按实例合并。
 */
import { getServices } from '@/services';
import type { LocalDataCategory } from '@/services/data';
import { SETTINGS_STORAGE_KEY, useAppSettingsStore } from '@/lib/settings';
import { THEME_STORAGE_KEY, applyTheme, useThemeStore } from '@/lib/theme';
import { useConnectionStore } from './connectionStore';
import { useContactStore } from './contactStore';
import { useIdentityStore } from './identityStore';
import { useInstanceStore } from './instanceStore';
import { useSessionStore } from './sessionStore';

/** 是否已完成接线（幂等） */
let initialized = false;

/** E-3：在途会话刷新的实例集合（重连抖动/状态回放不叠加重复查询） */
const refreshingInstances = new Set<string>();

/**
 * E-3：连接成功（connected 转换）后把该实例的会话合并进聚合列表。
 * 背景：连接服务在 lifecycle.connect 上报后自动 ensure AstrBot 私聊会话（E-2），
 * 但 connected 状态广播早于会话补建落库——故该实例仍无会话且保持连接时，
 * 做一次有界延迟复查（200ms，单次），确保首连/重连后立即可见。
 */
async function mergeSessionsOnConnected(instanceId: string): Promise<void> {
  if (refreshingInstances.has(instanceId)) return;
  refreshingInstances.add(instanceId);
  try {
    await useSessionStore.getState().loadSessions(instanceId);
    const shouldRecheck = (): boolean =>
      useConnectionStore.getState().states[instanceId]?.status === 'connected' &&
      !useSessionStore.getState().sessions.some((s) => s.instanceId === instanceId);
    if (shouldRecheck()) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      if (shouldRecheck()) await useSessionStore.getState().loadSessions(instanceId);
    }
  } catch (err) {
    console.warn(`[stores] 连接后会话列表合并失败（instanceId=${instanceId}）`, err);
  } finally {
    refreshingInstances.delete(instanceId);
  }
}

/**
 * 初始化接线：连接状态镜像、消息事件接入、身份与实例列表预加载。
 * 不自动连接实例（连接时机属 UI 决策，由页面调用 connectionStore.connect）。
 */
export function initStores(): void {
  if (initialized) return;
  initialized = true;

  const services = getServices();
  services.connection.subscribeState((s) => {
    const prev = useConnectionStore.getState().states[s.instanceId]?.status;
    useConnectionStore.getState().applyState(s);
    // E-3：状态流转到 connected（首连/重连成功）时合并该实例的会话进聚合列表
    if (s.status === 'connected' && prev !== 'connected') {
      void mergeSessionsOnConnected(s.instanceId);
    }
  });
  services.connection.onEvent((event, ctx) => useSessionStore.getState().ingestEvent(event, ctx));

  void useIdentityStore.getState().load();
  // M3a：实例列表就绪后再聚合加载联系人（persona 置头条目由服务层 listFriends 合成）
  void (async () => {
    await useInstanceStore.getState().load();
    await useContactStore.getState().loadContacts();
  })();
}

/**
 * 删除实例的组合编排（避免 store 间模块环依赖）：
 * 断开连接 → 本地会话/联系人缓存清理 → 级联删除（服务层） → 实例列表与聚合会话刷新。
 */
export async function removeInstance(instanceId: string): Promise<void> {
  useConnectionStore.getState().disconnect(instanceId);
  useSessionStore.getState().removeInstanceSessions(instanceId);
  useContactStore.getState().removeInstanceContacts(instanceId);
  await useInstanceStore.getState().remove(instanceId);
  await useSessionStore.getState().loadSessions();
}

/**
 * 删除勾选的本地数据（设置页「数据管理」）：
 * 服务层清理 → 对应内存镜像复位。连接保持（聊天记录删除后新消息会重新建会话），
 * 实例/身份/其他类别数据不受影响；调用方负责刷新统计与 toast。
 */
export async function deleteLocalData(categories: LocalDataCategory[]): Promise<void> {
  const data = getServices().data;
  // 固定顺序执行（与 UI 勾选顺序无关），避免多条清理语句交叠
  if (categories.includes('cache')) {
    await data.clearCache();
  }
  if (categories.includes('chat')) {
    await data.clearChatHistory();
    useSessionStore.getState().clearAllSessions();
  }
  if (categories.includes('contacts')) {
    await data.clearContacts();
    useContactStore.getState().clearAllContacts();
  }
}

/**
 * 重置应用：断开全部连接 → 清空数据库 → 本地偏好复位 → 内存镜像复位。
 * 「未配置身份」由 App 既有 effect 自动弹身份向导，无需整页 reload；
 * 数据库文件与表结构保留（user_version 不回退）。
 */
export async function resetApplication(): Promise<void> {
  // 先断开全部连接：实例行删除后不能再有 WS 事件写入（外键失败/噪声）
  for (const instanceId of Object.keys(useConnectionStore.getState().states)) {
    useConnectionStore.getState().disconnect(instanceId);
  }
  await getServices().data.resetApp();

  // 本地偏好复位：移除持久化键 + 对应 store 回默认（隐私模式等 localStorage 不可用时静默）
  try {
    localStorage.removeItem(THEME_STORAGE_KEY);
    localStorage.removeItem(SETTINGS_STORAGE_KEY);
  } catch {
    // localStorage 不可用：仅复位会话内状态
  }
  useThemeStore.setState({ mode: 'system' });
  applyTheme('system');
  useAppSettingsStore.setState({ streamMode: 'typewriter' });

  // 内存镜像复位（loaded 保持 true：空态即真源，避免启动 effect 再次拉取造成闪回）
  useConnectionStore.getState().clearAllStates();
  useSessionStore.getState().clearAllSessions();
  useContactStore.getState().clearAllContacts();
  useInstanceStore.getState().clearAllInstances();
  useIdentityStore.getState().clearIdentity();
}

// 说明（INC-2 bind 模式退役）：实例保存的联系人同步编排（含其结果类型）已随
// 实例 profile 同步机制整体删除——实例保存回归 instanceStore.save 直调（persona 展示跟随
// 实例资料由会话层 resolveSessionDisplay 统一口径，见 frontend 任务）。

export { useSessionStore, useConnectionStore, useInstanceStore, useIdentityStore, useContactStore };
