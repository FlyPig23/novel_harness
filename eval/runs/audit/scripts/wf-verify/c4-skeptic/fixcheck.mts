import * as full from '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf-verify/c4-skeptic/patched/src/address.ts';
import * as min from '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/wf-verify/c4-skeptic/patched/src/address.min.ts';
import * as orig from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/address.ts';
const ch = (name: string, aliases: string[] = []) => ({ name, ...(aliases.length ? { aliases } : {}), traits: '', status: '', firstScene: 1, lastScene: 1 });
const characters = [ch('沈知秋'), ch('沈立山'), ch('沈立言', ['二叔']), ch('周岚', ['二婶']), ch('沈若溪', ['堂妹']), ch('沈立梅', ['小姑']), ch('韩舟'), ch('陆衡')];
const state: any = { version: 1, scenes: [], characters, hooks: [], facts: [], relations: [], nextHookId: 1 };
const AUTHORED = ['沈立山是沈知秋的父亲，十二年前出车祸去世','沈立言是沈知秋的二叔（沈立山的弟弟），沈若溪的父亲','周岚是沈立言的妻子，沈若溪的母亲，沈知秋的二婶','沈立梅是沈知秋的小姑，韩舟的母亲','韩舟是沈知秋和沈若溪的表弟，管爷爷叫外公','陆衡是沈知秋的前男友，现在是沈若溪的未婚夫'];
for (const [label, m] of [['orig', orig], ['min (stopAfter only)', min], ['full (+公婆夫爷奶太)', full]] as const) {
  const info = (m as any).buildFamily(state, AUTHORED);
  console.log('==', label);
  for (const s of ['“那个小姑娘是谁？”', '“二叔公昨天来过。”', '“堂妹夫也来了。”', '“小姑今天来了。”', '“那个小姑娘，小姑你认识吗？”', '“三叔公来过。”'])
    console.log('  ', s, JSON.stringify((m as any).findCandidates(s, state, info).map((c: any) => c.form + '→' + (c.target ?? '?'))));
}
