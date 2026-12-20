/**
 * 图片后台解码辅助单测：
 * - Node/测试环境没有离屏全局 API 时，thumb/full 兜底原样返回 data URL（尺寸 0/0、不抛错）；
 * - 非法 dataUrl（空/非 data:/空载荷）reject。
 */
import { describe, expect, it } from 'vitest';

import { decodeImageFull, decodeImageThumbnail } from '@/lib/image-decode';

const DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAAAckJHRggAAAANIUJBRRwAAAAAA/AAA//8AAAAA';

describe('image-decode：离屏 API 不可用时的安全兜底', () => {
  it('decodeImageThumbnail/decodeImageFull 原样返回 data URL（尺寸 0/0，不抛错）', async () => {
    const thumb = await decodeImageThumbnail(DATA_URL);
    expect(thumb).toEqual({ src: DATA_URL, width: 0, height: 0 });
    const thumbWithEdge = await decodeImageThumbnail(DATA_URL, 128);
    expect(thumbWithEdge).toEqual({ src: DATA_URL, width: 0, height: 0 });
    const full = await decodeImageFull(DATA_URL);
    expect(full).toEqual({ src: DATA_URL, width: 0, height: 0 });
  });

  it('非法 dataUrl 输入 reject（空 / 非 data: / 空载荷）', async () => {
    const badInputs = ['', 'https://cdn.example.com/a.png', 'data:image/png;base64,'];
    for (const bad of badInputs) {
      let thumbThrew = false;
      try {
        await decodeImageThumbnail(bad);
      } catch {
        thumbThrew = true;
      }
      expect(thumbThrew).toBe(true);
      let fullThrew = false;
      try {
        await decodeImageFull(bad);
      } catch {
        fullThrew = true;
      }
      expect(fullThrew).toBe(true);
    }
  });
});
