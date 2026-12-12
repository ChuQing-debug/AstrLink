/**
 * 设置页「更新」区块：渠道开关、检查按钮、状态文案、下载进度与重启安装入口。
 * 弹窗由全局 <UpdateDialogs /> 承担（下载完成时用户可能已离开设置页）。
 */
import { DownloadIcon, RefreshCwIcon } from 'lucide-react';
import { openUrl } from '@tauri-apps/plugin-opener';

import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { formatBytes } from '@/lib/format';
import { useAppSettingsStore } from '@/lib/settings';
import { toast } from '@/lib/toast';
import { useUpdateStore } from '@/lib/update-store';

const RELEASES_PAGE = 'https://github.com/ChuQing-debug/AstrLink/releases';

const REASON_TEXT: Record<string, string> = {
  up_to_date: '已是最新版本',
  no_release: '仓库暂无可用版本',
  no_asset: '该版本没有可用的 Windows 安装包，请到发布页手动下载',
  no_digest: '该版本缺少完整性校验信息，已阻止自动更新，请到发布页手动下载',
};

async function openExternal(url: string): Promise<void> {
  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    try {
      await openUrl(url);
      return;
    } catch (err) {
      console.warn('[update] 打开外部链接失败，回退 window.open', err);
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export function UpdateSection() {
  const channel = useAppSettingsStore((s) => s.updateChannel);
  const lastCheckedAt = useAppSettingsStore((s) => s.lastCheckedAt);
  const phase = useUpdateStore((s) => s.phase);
  const info = useUpdateStore((s) => s.info);
  const downloaded = useUpdateStore((s) => s.downloaded);
  const progress = useUpdateStore((s) => s.progress);
  const error = useUpdateStore((s) => s.error);
  const setChannel = useUpdateStore((s) => s.setChannel);
  const check = useUpdateStore((s) => s.check);
  const download = useUpdateStore((s) => s.download);
  const cancel = useUpdateStore((s) => s.cancel);
  const installNow = useUpdateStore((s) => s.installNow);

  const busy = phase === 'checking' || phase === 'downloading' || phase === 'installing';
  const percent =
    progress.total && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : null;

  const handleCheck = async (): Promise<void> => {
    const result = await check({ manual: true });
    if (result?.available) return;
    if (result) {
      toast('info', REASON_TEXT[result.reason ?? ''] ?? '暂无可自动更新的版本');
      return;
    }
    const message = useUpdateStore.getState().error;
    if (message) toast('error', `检查更新失败：${message}`);
  };

  const statusText = (): string => {
    switch (phase) {
      case 'checking':
        return '正在检查更新…';
      case 'up-to-date':
        if (info?.reason && info.reason !== 'up_to_date') {
          return REASON_TEXT[info.reason] ?? '暂无可自动更新的版本';
        }
        if (channel === 'stable' && __APP_VERSION__.includes('-')) {
          return `当前为测试版，正式渠道暂无更新${info?.latestVersion ? `（最新 v${info.latestVersion}）` : ''}`;
        }
        return info?.latestVersion && info.latestVersion === info.currentVersion
          ? `已是最新版本（v${info.latestVersion}）`
          : '已是最新版本';
      case 'available':
        return info?.latestVersion ? `发现新版本 v${info.latestVersion}` : '发现新版本';
      case 'downloading':
        return info?.latestVersion ? `正在下载 v${info.latestVersion}…` : '正在下载…';
      case 'downloaded':
        return downloaded ? `已下载 v${downloaded.version}，等待安装` : '更新已下载';
      case 'installing':
        return '正在启动安装程序…';
      case 'error':
        return error ?? '检查更新失败';
      default:
        return lastCheckedAt > 0 ? `上次检查：${new Date(lastCheckedAt).toLocaleString()}` : '尚未检查';
    }
  };

  return (
    <section className="rounded-xl border bg-card p-4">
      <h2 className="text-sm font-medium">更新</h2>
      <p className="mt-0.5 text-xs text-muted-foreground">
        从 GitHub Releases 检查并安装新版本；自动更新仅使用 Inno Setup 安装包。
      </p>

      <div className="mt-3 space-y-3">
        <label className="flex items-center justify-between gap-3 rounded-lg border p-3">
          <span className="min-w-0">
            <span className="text-sm font-medium">接收测试版更新</span>
            <span className="mt-0.5 block text-xs text-muted-foreground">
              开启后包含 alpha / beta 预发布版本；默认仅检查正式版。
            </span>
          </span>
          <Switch
            checked={channel === 'beta'}
            disabled={busy}
            onCheckedChange={(checked) => setChannel(checked ? 'beta' : 'stable')}
          />
        </label>

        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" disabled={busy} onClick={() => void handleCheck()}>
            <RefreshCwIcon data-icon="inline-start" className={phase === 'checking' ? 'animate-spin' : undefined} />
            {phase === 'checking' ? '检查中…' : '检查更新'}
          </Button>
          <span className="text-xs text-muted-foreground">{statusText()}</span>
          <span className="ml-auto font-mono text-xs text-muted-foreground">当前 v{__APP_VERSION__}</span>
        </div>

        {phase === 'downloading' ? (
          <div className="space-y-2 rounded-lg border p-3">
            <div
              role="progressbar"
              aria-label="更新包下载进度"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent ?? undefined}
              className="h-2 w-full overflow-hidden rounded-full bg-muted"
            >
              <div
                className={percent === null ? 'h-full w-1/3 animate-pulse rounded-full bg-primary' : 'h-full rounded-full bg-primary transition-[width] duration-200'}
                style={percent === null ? undefined : { width: `${percent}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {formatBytes(progress.downloaded)}
                {progress.total ? ` / ${formatBytes(progress.total)}` : ''}
                {percent !== null ? ` · ${percent}%` : ''}
              </span>
              <Button variant="outline" size="sm" onClick={cancel}>
                取消下载
              </Button>
            </div>
          </div>
        ) : null}

        {phase === 'available' && info?.available ? (
          <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
            <span className="text-xs text-muted-foreground">
              v{info.currentVersion} → v{info.latestVersion}
              {info.prerelease ? '（测试版）' : ''}
            </span>
            <Button size="sm" onClick={() => void download()}>
              <DownloadIcon data-icon="inline-start" />
              下载更新
            </Button>
          </div>
        ) : null}

        {downloaded ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
            <span className="min-w-0 text-xs text-muted-foreground">
              更新包 v{downloaded.version} 已下载 · {formatBytes(downloaded.size)}
              {error ? <span className="mt-0.5 block text-destructive">{error}</span> : null}
            </span>
            <Button
              size="sm"
              disabled={phase === 'installing'}
              onClick={() => void installNow()}
            >
              {phase === 'installing' ? '正在安装…' : '重启安装'}
            </Button>
          </div>
        ) : null}

        {phase === 'error' && !downloaded ? (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">
            <span className="min-w-0 flex-1">{error}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void openExternal(info?.releaseUrl ?? RELEASES_PAGE)}
            >
              打开发布页
            </Button>
          </div>
        ) : null}

        {phase !== 'error' ? (
          <div className="text-right">
            <Button
              variant="link"
              size="sm"
              className="h-auto px-0 text-xs text-muted-foreground"
              onClick={() => void openExternal(info?.releaseUrl ?? RELEASES_PAGE)}
            >
              前往 GitHub Releases
            </Button>
          </div>
        ) : null}
      </div>
    </section>
  );
}
