/**
 * 应用主视图导航 store（全局可访问的当前视图；替代 App 内部 useState）。
 * 根层弹窗（实例主页/动态详情）与作者头像点击都需要触发页面切换（如进入用户主页、
 * 打开实例主会话后切回消息页），统一经本 store 切换，不通过多层 props 透传。
 */
import { create } from 'zustand';

/** 主视图标识（设置/资料编辑为弹窗，不属于主视图） */
export type AppView = 'messages' | 'dynamic' | 'contacts' | 'instances' | 'profile';

export interface NavigationState {
  view: AppView;
  /** 待消费的「聚焦动态发布区」请求（写动态跳转公共流后自动聚焦输入框） */
  pendingComposerFocus: boolean;
  setView: (view: AppView) => void;
  /** 切到公共动态流并请求聚焦发布输入区 */
  openFeedComposer: () => void;
  /** 消费一次聚焦请求（DynamicPage 消费后清空） */
  consumeComposerFocus: () => void;
}

export const useNavigationStore = create<NavigationState>()((set) => ({
  view: 'messages',
  pendingComposerFocus: false,
  setView: (view) => set({ view }),
  openFeedComposer: () => set({ view: 'dynamic', pendingComposerFocus: true }),
  consumeComposerFocus: () => set({ pendingComposerFocus: false }),
}));
