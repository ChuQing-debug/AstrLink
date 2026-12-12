/**
 * 全局更新弹窗：手动检查发现新版本（available）与下载完成（ready）。
 * 挂在 App 根部，保证用户离开设置页后下载完成仍能看到安装提示。
 * Release notes 属于外部内容：按纯文本渲染，不使用 innerHTML。
 */
import { DownloadIcon, RotateCwIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useUpdateStore } from '@/lib/update-store';

export function UpdateDialogs() {
  const dialog = useUpdateStore((s) => s.dialog);
  const info = useUpdateStore((s) => s.info);
  const downloaded = useUpdateStore((s) => s.downloaded);
  const download = useUpdateStore((s) => s.download);
  const installNow = useUpdateStore((s) => s.installNow);
  const dismissDialog = useUpdateStore((s) => s.dismissDialog);

  const availableOpen = dialog === 'available' && info?.available === true;
  const readyOpen = dialog === 'ready' && downloaded !== null;

  return (
    <>
      <Dialog open={availableOpen} onOpenChange={(open) => (open ? undefined : dismissDialog())}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              发现新版本 v{info?.latestVersion}
              {info?.prerelease ? '（测试版）' : ''}
            </DialogTitle>
            <DialogDescription>
              当前版本 v{info?.currentVersion}。下载完成后可选择立即重启安装或稍后处理。
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-3 text-xs leading-5">
            {info?.notes || '（该版本未提供更新说明）'}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={dismissDialog}>
              稍后
            </Button>
            <Button onClick={() => void download()}>
              <DownloadIcon data-icon="inline-start" />
              下载更新
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={readyOpen} onOpenChange={(open) => (open ? undefined : dismissDialog())}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>更新已下载 · v{downloaded?.version}</DialogTitle>
            <DialogDescription>
              安装包已通过 SHA-256 校验。点击「立即重启安装」会断开当前连接并关闭应用，安装完成后自动重启。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={dismissDialog}>
              稍后
            </Button>
            <Button onClick={() => void installNow()}>
              <RotateCwIcon data-icon="inline-start" />
              立即重启安装
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
