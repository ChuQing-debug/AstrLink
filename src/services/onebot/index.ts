/**
 * OneBot 协议层 barrel：解析/序列化纯函数统一出口（core-logic 内部 + test-qa 单测挂载点）。
 * 均为无副作用纯函数，可脱离 Tauri 运行时独立单测（ARCH §8）。
 */
export * from './parse';
export * from './serialize';
