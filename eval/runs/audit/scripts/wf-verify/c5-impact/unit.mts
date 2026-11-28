import { buildFamily, findCandidates, verdict } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import type { Character, State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';

const ch = (name: string, aliases: string[] = []): Character => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const AUTHORED = [
  '沈立山是沈知秋的父亲，十二年前出车祸去世',
  '沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲',
  '周岚是沈立言的妻子，沈若溪的母亲，沈知秋的二婶',
  '沈立梅是沈知秋的小姑，韩舟的母亲',
  '韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公',
];
for (const withAlias of [true, false]) {
  const chars = [ch('沈知秋'), ch('沈立山'), ch('沈立言', withAlias ? ['二叔'] : []), ch('周岚', withAlias ? ['二婶'] : []), ch('沈若溪'), ch('沈立梅', withAlias ? ['小姑'] : []), ch('韩舟')];
  const state: State = { version: 1, scenes: [], characters: chars, hooks: [], facts: [], relations: [], nextHookId: 1 };
  const info = buildFamily(state, AUTHORED);
  console.log(`\n===== alias on 沈立言 = ${withAlias}`);
  const cases: [string, string][] = [
    ['“知秋姐的二叔不就是我二舅吗？”', '韩舟'],
    ['“知秋的二叔昨天来过。”', '沈若溪'],
    ['“知秋的二叔昨天来过。”', '韩舟'],
    ['“知秋她二叔昨天来过。”', '韩舟'],
    ['“知秋家二叔昨天来过。”', '韩舟'],
    ['“表姐的二叔就是我二舅。”', '韩舟'],
    ['“若溪的爸爸昨天来过。”', '韩舟'],
    ['“知秋的二婶昨天来过。”', '韩舟'],
    ['“沈知秋的小姑是我妈。”', '韩舟'],
    ['“你二叔昨天来过。”', '韩舟'],
  ];
  for (const [q, sp] of cases) {
    const cs = findCandidates(q, state, info);
    const out = cs.map((c) => {
      // bare: try the obviously correct referent
      const targets = c.target ? [c.target] : ['沈立言', '周岚', '沈立梅'].filter((t) => (c.form.includes('叔') && t === '沈立言') || (c.form.includes('婶') && t === '周岚') || (c.form.includes('姑') && t === '沈立梅') || (c.form.includes('舅') && t === '沈立言'));
      return `${c.form}->${c.target ?? '(ask:' + targets.join(',') + ')'}: ${targets.map((t) => verdict(sp, { ...c, target: t }, info)?.claim ?? 'ok').join(' | ')}`;
    });
    console.log(`${sp} ${q}\n    ${out.join('\n    ') || '(no candidates)'}`);
  }
}
