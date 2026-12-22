/**
 * stores barrel：统一出口 + initStores（服务层事件到 store 的接线，应用启动时调用一次）。
 *
 * UI 层使用要点：
 * 1. 应用入口（main.tsx 或 App 挂载前）调用 `initStores()`；
 * 2. 会话数据读 useSessionStore（聚合全实例视图），发消息走 sendText/sendMessage（勿绕过 services 直写）；
 * 3. 联系人数据读 useContactStore（聚合全实例好友/群，persona 置头条目由服务层合成），
 *    显示名解析用 contactStore 的 resolveContactDisplay 纯函数；
 * 4. 连接时机属 UI 决策：页面调用 connectionStore.connect，connected 后会话列表自动按实例合并。
 */
import { getServices } from '@/services';
import type { LocalDataCategory } from '@/services/data';
import type { InstanceConfig } from '@/types';
import { SETTINGS_STORAGE_KEY, useAppSettingsStore } from '@/lib/settings';
import { LOCALE_STORAGE_KEY, applyLocale, resolveLocale, useLocaleStore } from '@/lib/i18n';
import { THEME_STORAGE_KEY, applyTheme, useThemeStore } from '@/lib/theme';
import { HIDDEN_SESSIONS_STORAGE_KEY, useHiddenSessionsStore } from '@/lib/hidden-sessions';
import { CHAT_DRAFTS_STORAGE_KEY, useChatDraftsStore } from '@/lib/chat-drafts';
import { useUpdateStore } from '@/lib/update-store';
import { refreshBackgroundLabels, syncBackgroundMode } from '@/lib/background-run';
import { resetBackgroundNotifyState } from './backgroundNotify';
import { useConnectionStore } from './connectionStore';
import { useDynamicStore } from './dynamicStore';
import { useNavigationStore } from './navigationStore';
import { useProfileOverlayStore } from './profileOverlayStore';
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

  // 后台运行：启动时把持久化开关同步到 Rust（开启则恢复系统托盘）
  void syncBackgroundMode(useAppSettingsStore.getState().backgroundRun);
  // 设置页切换开关即时同步（创建/移除系统托盘）
  useAppSettingsStore.subscribe((state, prev) => {
    if (state.backgroundRun !== prev.backgroundRun) void syncBackgroundMode(state.backgroundRun);
  });
  // 界面语言变化时刷新托盘菜单文案（关闭后台时内部为空操作）
  useLocaleStore.subscribe((state, prev) => {
    if (state.locale !== prev.locale) void refreshBackgroundLabels();
  });

  void useIdentityStore.getState().load();
  // M3a：实例列表就绪后再聚合加载联系人（V8：每实例内置好友行随实例保存落库）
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
 * 实例保存的组合编排（V8 好友列表绑定实例名单）：
 * 服务层保存时同步该实例内置好友行（origin='instance'）→ 重拉该实例联系人镜像，
 * 使实例 displayName/avatarPath 变更即时反映到联系人页/聊天列表（dirty 条目服务层已豁免）。
 */
export async function saveInstance(cfg: InstanceConfig): Promise<InstanceConfig> {
  const saved = await useInstanceStore.getState().save(cfg);
  await useContactStore.getState().loadContacts(saved.id);
  return saved;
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
    // V8：清联系人只清 manual/群/陌生人，内置实例好友行保留——重拉镜像而非清空
    // （清空会让已配置实例从联系人页/聊天列表显示链中消失，违背"好友列表绑定实例名单"）
    if (!useInstanceStore.getState().loaded) await useInstanceStore.getState().load();
    await useContactStore.getState().loadContacts();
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
    localStorage.removeItem(LOCALE_STORAGE_KEY);
    localStorage.removeItem(HIDDEN_SESSIONS_STORAGE_KEY);
    localStorage.removeItem(CHAT_DRAFTS_STORAGE_KEY);
  } catch {
    // localStorage 不可用：仅复位会话内状态
  }
  useThemeStore.setState({ mode: 'system' });
  applyTheme('system');
  // 语言：store 仅复位内存态（不写 localStorage），并同步 <html lang>
  useLocaleStore.getState().resetToSystem();
  applyLocale(resolveLocale('system'));
  // 后台运行偏好复位：关闭托盘并清空通知去重状态
  void syncBackgroundMode(false);
  resetBackgroundNotifyState();
  useAppSettingsStore.setState({
    streamMode: 'default',
    updateChannel: 'stable',
    lastCheckedAt: 0,
    backgroundRun: false,
  });
  // 更新缓存不属于本地业务数据，但重置语义应回到首次启动状态：中止下载并清掉安装包。
  getServices().update.cancel();
  void getServices().update.cleanup(null).catch((err: unknown) => {
    console.warn('[stores] 清理更新缓存失败', err);
  });
  useUpdateStore.setState({
    phase: 'idle',
    info: null,
    downloaded: null,
    progress: { downloaded: 0, total: null },
    error: null,
    dialog: 'none',
  });

  // 内存镜像复位（loaded 保持 true：空态即真源，避免启动 effect 再次拉取造成闪回）
  useConnectionStore.getState().clearAllStates();
  useSessionStore.getState().clearAllSessions();
  useHiddenSessionsStore.getState().clearAll();
  useChatDraftsStore.getState().clearAll();
  useContactStore.getState().clearAllContacts();
  useInstanceStore.getState().clearAllInstances();
  useIdentityStore.getState().clearIdentity();
  useDynamicStore.getState().reset();
}

// 说明（V8 好友列表绑定实例名单）：实例保存的联系人同步在服务层完成（内置好友行默认资料），
// UI 侧统一经上方 saveInstance 编排刷新联系人镜像；会话展示经 resolveSessionDisplay 读同一
// 好友记录（与联系人页同源），实例表单保存后无需额外会话标题同步。

export {
  useSessionStore,
  useConnectionStore,
  useInstanceStore,
  useIdentityStore,
  useContactStore,
  useDynamicStore,
  useNavigationStore,
  useProfileOverlayStore,
};
