import { buildFamily, verdict } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import type { Character, Relation, State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
const ch = (name: string, aliases: string[] = []): Character => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const rel = (a: string, b: string, relation: string, since = 1): Relation => ({ a, b, relation, since });
const st = (characters: Character[], relations: Relation[] = []): State => ({ version: 1, scenes: [], characters, hooks: [], facts: [], relations, nextHookId: 1 });
const v = (info: ReturnType<typeof buildFamily>, s: string, form: string, target: string) => verdict(s, { quote: '', at: 0, pos: 0, form, target }, info)?.claim ?? 'OK';
const chars = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪', ['堂妹']), ch('沈立梅', ['小姑']), ch('韩舟'), ch('陆衡')];

// E1: the README motivating example written naturally: 韩舟是沈立言的外甥
let info = buildFamily(st(chars), ['沈立山是沈知秋的父亲', '沈立言是沈知秋的二叔（沈立山的弟弟）', '韩舟是沈立言的外甥']);
console.log('E1 外甥 only: 韩舟 二舅->沈立言:', v(info, '韩舟', '二舅', '沈立言'), '| 韩舟 二伯->沈立言 (real error):', v(info, '韩舟', '二伯', '沈立言'));

// E2: README relations template example style: 表哥 only
info = buildFamily(st(chars), ['沈立山是沈知秋的父亲', '沈立言是沈知秋的二叔', '沈立梅是沈知秋的小姑', '韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公']);
console.log('E2 表弟 + 外公 rule: 韩舟 二舅->沈立言:', v(info, '韩舟', '二舅', '沈立言'), '| 韩舟 二叔->沈立言 (real error):', v(info, '韩舟', '二叔', '沈立言'));

// E3: realistic extraction-only state with aliases (viewpoint inferred) and parents recorded separately (no 妻子)
info = buildFamily(st(chars, [rel('沈若溪', '沈知秋', '堂妹'), rel('沈立梅', '沈知秋', '小姑'), rel('周岚', '沈若溪', '母亲'), rel('沈立言', '沈若溪', '父亲')]), []);
console.log('E3 viewpoint', info.viewpoint, '| 沈知秋 二婶->周岚:', v(info, '沈知秋', '二婶', '周岚'), '| 沈知秋 婶婶->周岚:', v(info, '沈知秋', '婶婶', '周岚'), '| 沈若溪 妈? n/a');
// E4: (b) without aliases giving viewpoint: 周岚 is mother of 沈若溪, 沈立言 father, 沈知秋 堂姐 of 沈若溪
const chars2 = [ch('沈知秋'), ch('沈立言'), ch('周岚'), ch('沈若溪'), ch('沈立山')];
info = buildFamily(st(chars2), ['沈立言是沈若溪的父亲', '周岚是沈若溪的母亲', '沈若溪是沈知秋的堂妹']);
console.log('E4 no aliases: 沈知秋 婶婶->周岚:', v(info, '沈知秋', '婶婶', '周岚'), '| 沈知秋 二婶->周岚:', v(info, '沈知秋', '二婶', '周岚'));
info = buildFamily(st(chars2), ['沈立言是沈若溪的父亲', '周岚是沈若溪的母亲', '沈立言是沈知秋的二叔']);
console.log('E5 二叔 + parents: 沈知秋 婶婶->周岚:', v(info, '沈知秋', '婶婶', '周岚'), '| 二婶:', v(info, '沈知秋', '二婶', '周岚'));
