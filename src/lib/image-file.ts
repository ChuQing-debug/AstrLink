/**
 * 图片文件 → dataURL（虚拟身份向导与实例表单共用的头像上传逻辑）。
 * 校验：仅 image/*；≤ 2MB；读取失败以中文 Error 抛出（调用方 toast 即可）。
 */

/** 头像图片大小上限 */
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

export function readImageAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('请选择图片文件（PNG/JPG 等）'));
      return;
    }
    if (file.size > MAX_AVATAR_BYTES) {
      reject(new Error('头像图片不能超过 2MB'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result) {
        resolve(reader.result);
      } else {
        reject(new Error('读取图片失败，请重试'));
      }
    };
    reader.onerror = () => reject(new Error('读取图片失败，请重试'));
    reader.readAsDataURL(file);
  });
}
