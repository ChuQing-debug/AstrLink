/**
 * 解析层单测（内部规格 §4.3）：CQ 码字符串与数组段双格式互归一化、畸形输入不抛异常、
 * UnknownSegment 兜底、转义规则、node 内联递归。
 */
import { describe, expect, it } from 'vitest';

import {
  escapeCQParam,
  escapeCQText,
  parseCQString,
  parseMessageInput,
  parseWireSegment,
  segmentsToCQString,
  segmentsToWireSegments,
  unescapeCQParam,
  unescapeCQText,
} from '@/services/onebot';

describe('解析层：CQ 码字符串 → 段数组', () => {
  it('混合文本与 face 段，往返一致', () => {
    const r = parseCQString('早上好[CQ:face,id=1]晚上好');
    expect(r.warnings).toHaveLength(0);
    expect(r.segments.map((s) => s.type)).toEqual(['text', 'face', 'text']);
    expect(r.segments[0]).toEqual({ type: 'text', data: { text: '早上好' } });
    expect(r.segments[1]).toEqual({ type: 'face', data: { id: '1' } });
    expect(r.segments[2]).toEqual({ type: 'text', data: { text: '晚上好' } });
    expect(segmentsToCQString(r.segments)).toBe('早上好[CQ:face,id=1]晚上好');
  });

  it('image 段 url 保留、at 段 qq 归一化为 string', () => {
    const r = parseCQString('[CQ:image,file=abc.jpg,url=https://example.com/a.png]看看[CQ:at,qq=all]');
    expect(r.warnings).toHaveLength(0);
    expect(r.segments[0].type).toBe('image');
    if (r.segments[0].type === 'image') {
      expect(r.segments[0].data.url).toBe('https://example.com/a.png');
      expect(r.segments[0].data.file).toBe('abc.jpg');
    }
    expect(r.segments[2].type).toBe('at');
    if (r.segments[2].type === 'at') {
      expect(r.segments[2].data.qq).toBe('all');
    }
  });

  it('旧式位置参数（[CQ:face,1]）兼容', () => {
    const r = parseCQString('[CQ:face,1]');
    expect(r.segments[0]).toEqual({ type: 'face', data: { id: '1' } });
  });

  it('CQ 码转义反转义（&#91; &#93; &amp; 参数含 &#44;）', () => {
    // 缺 text 字段的 text 段 → 占位段 + warning
    const bad = parseCQString('[CQ:text,]&amp;&#91;括号&#93;');
    expect(bad.segments[0].type).toBe('unknown');
    expect(bad.warnings).toHaveLength(1);
    expect(bad.segments[1]).toEqual({ type: 'text', data: { text: '&[括号]' } });
    // 常规反转义路径
    const t = parseCQString('a&#91;b&#93;c&amp;d');
    expect(t.segments[0]).toEqual({ type: 'text', data: { text: 'a[b]c&d' } });
    // 编码方向
    expect(escapeCQText('[&]')).toBe('&#91;&amp;&#93;');
    expect(escapeCQParam('a,b')).toBe('a&#44;b');
    expect(unescapeCQParam('a&#44;b&#91;c&#93;')).toBe('a,b[c]');
    expect(unescapeCQText('&#91;x&#93;&amp;')).toBe('[x]&');
  });
});

describe('解析层：数组段（wire）归一化', () => {
  it('snake_case 键兼容 + ID 归一化 string', () => {
    const r = parseMessageInput([
      { type: 'at', data: { qq: 12345 } },
      { type: 'image', data: { file: 'a.png', url: 'https://x/a.png', file_name: 'a.png', file_size: 100 } },
    ]);
    expect(r.warnings).toHaveLength(0);
    expect(r.segments[0]).toEqual({ type: 'at', data: { qq: '12345' } });
    expect(r.segments[1]).toEqual({
      type: 'image',
      data: { file: 'a.png', url: 'https://x/a.png', fileName: 'a.png', fileSize: 100 },
    });
  });

  it('camelCase 键兼容', () => {
    const r = parseMessageInput([{ type: 'image', data: { file: 'b.png', fileName: 'b.png', fileSize: 5 } }]);
    expect(r.warnings).toHaveLength(0);
    if (r.segments[0].type === 'image') {
      expect(r.segments[0].data.fileName).toBe('b.png');
      expect(r.segments[0].data.fileSize).toBe(5);
    }
  });

  it('未识别段类型归 UnknownSegment（保留 originalType + raw）', () => {
    const r = parseMessageInput([{ type: 'json', data: { data: '{"k":1}' } }]);
    expect(r.warnings).toHaveLength(0); // unknown 归档属正常路径，不产生 warning
    expect(r.segments[0]).toEqual({ type: 'unknown', data: { originalType: 'json', raw: { data: '{"k":1}' } } });
  });

  it('非对象/缺 type/缺关键字段段 → 占位段 + warning', () => {
    const r = parseMessageInput([{ type: 'text', data: {} }, { type: '' }, 'oops', null, 42]);
    expect(r.segments).toHaveLength(5);
    expect(r.segments.every((s) => s.type === 'unknown')).toBe(true);
    expect(r.warnings.length).toBeGreaterThanOrEqual(4);
    const w2 = parseWireSegment(undefined, []);
    expect(w2.type).toBe('unknown');
  });

  it('node 内联 content 递归归一化（字符串 CQ 与数组两种形态）', () => {
    const r1 = parseMessageInput([{ type: 'node', data: { user_id: 1, nickname: 'n', content: 'hi[CQ:face,id=2]' } }]);
    const node1 = r1.segments[0];
    expect(node1.type).toBe('node');
    if (node1.type === 'node' && 'userId' in node1.data) {
      expect(node1.data.userId).toBe('1');
      expect(node1.data.nickname).toBe('n');
      expect(Array.isArray(node1.data.content)).toBe(true);
      expect((node1.data.content as Array<{ type: string }>).map((s) => s.type)).toEqual(['text', 'face']);
    }
    const r2 = parseMessageInput([{ type: 'node', data: { user_id: 2, nickname: 'm', content: [{ type: 'text', data: { text: 'x' } }] } }]);
    expect(r2.segments[0].type).toBe('node');
    // 引用形态
    const r3 = parseMessageInput([{ type: 'node', data: { id: '99' } }]);
    expect(r3.segments[0]).toEqual({ type: 'node', data: { id: '99' } });
  });

  it('reply/record/forward 段归一化', () => {
    const r = parseMessageInput([
      { type: 'reply', data: { id: 123 } },
      { type: 'record', data: { file: 'silk', url: 'https://x/a.mp3', file_name: 'voice.silk' } },
      { type: 'forward', data: { id: 'fwd-1' } },
    ]);
    expect(r.warnings).toHaveLength(0);
    expect(r.segments[0]).toEqual({ type: 'reply', data: { id: '123' } });
    expect(r.segments[1]).toEqual({ type: 'record', data: { file: 'silk', url: 'https://x/a.mp3', fileName: 'voice.silk' } });
    expect(r.segments[2]).toEqual({ type: 'forward', data: { id: 'fwd-1' } });
  });

  it('record 段 fileName 往返 wire（file_name）与 CQ 字符串', () => {
    const seg = { type: 'record' as const, data: { file: `base64://${'UklGRg=='}`, fileName: '我的语音.wav' } };
    expect(segmentsToWireSegments([seg])[0]).toEqual({
      type: 'record',
      data: { file: seg.data.file, file_name: '我的语音.wav' },
    });
    const cq = segmentsToCQString([seg]);
    expect(cq).toContain('[CQ:record,file=base64://UklGRg==,file_name=我的语音.wav]');
  });
});

describe('解析层：畸形输入防御（永不抛异常）', () => {
  it('空串 → 空段数组 + warning', () => {
    const r = parseCQString('');
    expect(r.segments).toEqual([]);
    expect(r.warnings).toHaveLength(1);
  });

  it('未闭合 CQ 码 → 按纯文本降级 + warning', () => {
    const r = parseCQString('abc[CQ:face,id=1');
    expect(r.segments[0].type).toBe('text');
    expect((r.segments[0].data as { text: string }).text).toContain('abc');
    expect(r.warnings).toHaveLength(1);
  });

  it('嵌套 CQ 码参数 → warning + 值原文保留', () => {
    const r = parseCQString('[CQ:at,qq=[CQ:face,id=1]]');
    expect(r.warnings.length).toBeGreaterThanOrEqual(1);
    expect(r.segments[0].type).toBe('at');
  });

  it('非 JSON/非字符串非数组输入 → 空段 + warning（不抛异常）', () => {
    const r1 = parseMessageInput(42);
    expect(r1.segments).toEqual([]);
    expect(r1.warnings).toHaveLength(1);
    const r2 = parseMessageInput(null);
    expect(r2.segments).toEqual([]);
    expect(r2.warnings).toHaveLength(1);
    const r3 = parseMessageInput({ type: 'text' });
    expect(r3.segments).toEqual([]);
    expect(r3.warnings).toHaveLength(1);
  });

  it('畸形 CQ 码类型名 → 纯文本保留', () => {
    const r = parseCQString('x[CQ:,,,]y');
    expect(r.segments).toEqual([{ type: 'text', data: { text: 'x[CQ:,,,]y' } }]);
    expect(r.warnings).toHaveLength(1);
  });
});

describe('解析层：契约段 → wire JSON / CQ 码', () => {
  it('wire 序列化输出 snake_case 键', () => {
    const wire = segmentsToWireSegments([
      { type: 'image', data: { file: 'a.png', url: 'https://x/a.png', fileName: 'a.png', fileSize: 100 } },
      { type: 'unknown', data: { originalType: 'music', raw: { url: 'm' } } },
      { type: 'at', data: { qq: 'all' } },
      { type: 'reply', data: { id: '42' } },
    ]);
    expect(wire[0]).toEqual({ type: 'image', data: { file: 'a.png', url: 'https://x/a.png', file_name: 'a.png', file_size: 100 } });
    expect(wire[1]).toEqual({ type: 'music', data: { url: 'm' } });
    expect(wire[2]).toEqual({ type: 'at', data: { qq: 'all' } });
    expect(wire[3]).toEqual({ type: 'reply', data: { id: '42' } });
  });

  it('双格式互归一化：CQ 字符串路径与数组段路径结果一致', () => {
    const cq = parseCQString('提醒[CQ:at,qq=10001]看[CQ:image,file=p.png]');
    const arr = parseMessageInput([
      { type: 'text', data: { text: '提醒' } },
      { type: 'at', data: { qq: '10001' } },
      { type: 'text', data: { text: '看' } },
      { type: 'image', data: { file: 'p.png' } },
    ]);
    expect(cq.segments).toEqual(arr.segments);
    expect(cq.warnings).toEqual(arr.warnings);
    // wire 输出也一致
    expect(segmentsToWireSegments(cq.segments)).toEqual(segmentsToWireSegments(arr.segments));
  });

  it('未知段 CQ 回写仅保留基本类型值', () => {
    const cq = segmentsToCQString([{ type: 'unknown', data: { originalType: 'share', raw: { url: 'https://a', score: 3, nested: { x: 1 } } } }]);
    expect(cq).toBe('[CQ:share,url=https://a,score=3]');
  });

  it('node 内联段 wire 序列化递归', () => {
    const wire = segmentsToWireSegments([
      { type: 'node', data: { userId: '1', nickname: 'n', content: [{ type: 'text', data: { text: 'hi' } }] } },
    ]);
    expect(wire[0]).toEqual({ type: 'node', data: { user_id: '1', nickname: 'n', content: [{ type: 'text', data: { text: 'hi' } }] } });
  });

  it('空段数组 → 空 CQ 串', () => {
    expect(segmentsToCQString([])).toBe('');
    expect(segmentsToWireSegments([])).toEqual([]);
  });
});
