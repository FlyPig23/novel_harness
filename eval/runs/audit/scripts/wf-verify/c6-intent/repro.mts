import { buildFamily, verdict } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
const ch = (name: string, aliases: string[] = []) => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const st = (chars: any[], relations: any[] = []) => ({ version: 1, scenes: [], characters: chars, hooks: [], facts: [], relations, nextHookId: 1 }) as any;
const v = (info: any, s: string, form: string, target: string) => verdict(s, { quote: '', at: 0, pos: 0, form, target }, info);

// (a) authored
{
  const chars = [ch('沈知秋'), ch('沈立言'), ch('韩舟')];
  const info = buildFamily(st(chars), ['沈立言是沈知秋的二叔', '韩舟是沈知秋的表弟']);
  console.log('(a) authored: has 韩舟?', info.family.has('韩舟'), 'named', info.family.named());
  console.log('  韩舟 二舅 ->', v(info, '韩舟', '二舅', '沈立言'));
  console.log('  韩舟 二叔 ->', v(info, '韩舟', '二叔', '沈立言'));
  console.log('  韩舟 二伯 ->', v(info, '韩舟', '二伯', '沈立言'));
  console.log('  陆衡(not in tree) 二舅 ->', v(info, '陆衡', '二舅', '沈立言'));
}
// (a) extracted
{
  const chars = [ch('沈知秋'), ch('沈立言'), ch('韩舟')];
  const info = buildFamily(st(chars, [
    { a: '沈立言', b: '沈知秋', relation: '二叔', since: 1 },
    { a: '韩舟', b: '沈知秋', relation: '表弟', since: 2 },
  ]), []);
  console.log('(a) extracted: 韩舟 二舅 ->', v(info, '韩舟', '二舅', '沈立言'));
}
// (a) variants: 外甥, 侄女
{
  const chars = [ch('沈知秋'), ch('沈立言'), ch('沈小雨'), ch('周岚')];
  const info = buildFamily(st(chars), ['沈立言是沈知秋的二叔', '沈小雨是沈立言的外甥女']);
  console.log('(a2) 外甥女: 沈小雨 二舅 for 沈立言 ->', v(info, '沈小雨', '二舅', '沈立言'));
  console.log('(a2) 外甥女: 沈小雨 小姑 for ? n/a');
}
// (b)
{
  const chars = [ch('沈若川'), ch('周岚'), ch('沈知远')];
  const info = buildFamily(st(chars), ['周岚是沈若川的母亲', '沈知远是沈若川的堂哥']);
  console.log('(b) kin 知远->周岚', info.family.kin('沈知远', '周岚'));
  console.log('  沈知远 婶婶 ->', v(info, '沈知远', '婶婶', '周岚'));
  console.log('  沈知远 伯母 ->', v(info, '沈知远', '伯母', '周岚'));
  console.log('  沈知远 二婶 ->', v(info, '沈知远', '二婶', '周岚'));
}
// (b) with explicit marriage
{
  const chars = [ch('沈若川'), ch('周岚'), ch('沈知远'), ch('沈立言')];
  const info = buildFamily(st(chars), ['周岚是沈若川的母亲', '沈立言是沈若川的父亲', '沈知远是沈若川的堂哥']);
  console.log('(b2) both parents named, no 妻子 line: kin 知远->周岚', info.family.kin('沈知远', '周岚'), ' 婶婶 ->', v(info, '沈知远', '婶婶', '周岚'));
  console.log('   周岚 管 沈立言 叫 老公 ->', v(info, '周岚', '老公', '沈立言'));
}
