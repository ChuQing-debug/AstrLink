/**
 * 单测环境语言锁（vitest setupFiles，先于任何业务模块加载执行）。
 *
 * 背景：Node 22 内置 navigator，language/languages 取自宿主系统区域
 * （本机 zh-TW、CI runner en-US）。i18n 的 system 模式按 navigator 解析语言，
 * 于是同一条错误文案在不同机器上走不同字典：CI 上英文、本机繁体（zh-TW 缺 key
 * 时回落中文原文）——断言中文文案的用例就出现「本机绿、CI 红」的假失败。
 *
 * 这里把语言固定为 zh-CN（zh-CN 无字典，中文原文即 key），令文案断言与宿主
 * 区域无关。需要验证多语言文案的用例应自行调用 translate(locale, key) 显式传
 * 语言，不要依赖宿主环境。
 */
if (typeof globalThis.navigator === 'object' && globalThis.navigator !== null) {
  Object.defineProperty(globalThis.navigator, 'language', {
    value: 'zh-CN',
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis.navigator, 'languages', {
    value: Object.freeze(['zh-CN']),
    configurable: true,
    writable: true,
  });
}
