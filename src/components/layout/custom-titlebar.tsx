/**
 * 自绘标题栏（用户拍板 2026-11-22：窗口标题与界面融为一体，替代系统原生标题栏）。
 * 方案（Tauri v2 官方模式，v2.tauri.app/learn/window-customization）：
 * - 窗口 decorations:false；本栏 data-tauri-drag-region 提供拖拽/双击最大化；
 * - 控制按钮走 @tauri-apps/api/window（minimize/toggleMaximize/close），权限见 capabilities；
 * - 双色带：左段与导航栏同底色（侧栏列视觉连续到顶），右段与主区同底色——无割裂感；
 * - 左段居中放应用 LOGO（与下方身份头像纵向呼应，方案 A，2026-11-22 用户拍板），
 *   右段左端为 "AstrLink" 文字标识；LOGO/文字 pointer-events-none，拖拽事件穿透到标题栏；
 * - 纯浏览器（mock dev）无窗口控制能力，不渲染。
 */
import { MinusIcon, SquareIcon, XIcon } from 'lucide-react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useT } from '@/lib/i18n'

const isTauriRuntime = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export function CustomTitlebar() {
  const t = useT()
  if (!isTauriRuntime) return null
  const win = getCurrentWindow()
  return (
    <div className="flex h-9 shrink-0 select-none">
      {/* 左段：延续导航栏底色 + 应用 LOGO（与下方身份头像同列居中；可拖拽/双击最大化） */}
      <div data-tauri-drag-region className="flex w-16 shrink-0 items-center justify-center bg-sidebar">
        <img
          src="/logo.png"
          alt="AstrLink Logo"
          draggable={false}
          className="pointer-events-none size-8"
        />
      </div>
      {/* 右段：主区底色 + 品牌文字 + 拖拽区 + 窗口控制（按钮自身阻断拖拽，天然可点） */}
      <div data-tauri-drag-region className="flex min-w-0 flex-1 items-center bg-background">
        <span className="pointer-events-none ml-3 font-brand text-xs leading-none font-bold tracking-wide text-muted-foreground">
          AstrLink
        </span>
        <div className="ml-auto flex">
          <button
            type="button"
            aria-label={t('最小化')}
            title={t('最小化')}
            onClick={() => void win.minimize()}
            className="flex h-9 w-11 items-center justify-center text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
          >
            <MinusIcon className="size-4" />
          </button>
          <button
            type="button"
            aria-label={t('最大化/还原')}
            title={t('最大化/还原')}
            onClick={() => void win.toggleMaximize()}
            className="flex h-9 w-11 items-center justify-center text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground"
          >
            <SquareIcon className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label={t('关闭')}
            title={t('关闭')}
            onClick={() => void win.close()}
            className="flex h-9 w-11 items-center justify-center text-muted-foreground transition-colors duration-150 hover:bg-status-error hover:text-white"
          >
            <XIcon className="size-4" />
          </button>
        </div>
      </div>
    </div>
  )
}
