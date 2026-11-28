import { buildFamily, findCandidates } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
import type { Character, State } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
const ch = (name: string, aliases: string[] = []): Character => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const AUTH = ['沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲', '沈立梅是沈知秋的小姑，韩舟的母亲', '韩舟是沈知秋和沈若溪的表弟'];
for (const withAlias of [false, true]) {
  const chars = [ch('沈知秋'), ch('沈立山'), ch('沈立言', withAlias ? ['二叔'] : []), ch('沈若溪', withAlias ? ['堂妹'] : []), ch('沈立梅', withAlias ? ['小姑'] : []), ch('韩舟')];
  const st: State = { version: 1, scenes: [], characters: chars, hooks: [], facts: [], relations: [], nextHookId: 1 };
  const info = buildFamily(st, AUTH);
  console.log('--- aliases:', withAlias);
  for (const s of ['“那个小姑娘是谁？”', '“二叔公昨天来过。”', '“堂妹夫也来了。”', '“二叔叔来了。”', '“小姑子不好惹。”', '“小姑姑来了。”']) {
    console.log(s, JSON.stringify(findCandidates(s, st, info).map((c) => ({ form: c.form, target: c.target }))));
  }
}
