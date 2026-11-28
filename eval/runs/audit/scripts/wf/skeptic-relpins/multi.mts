// Direct (no pipeline) check of the union-pool effect: scene with 林晚 + 周叙 + 许医生, each with own relations.
const P = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness';
const { relationItems, relationPins } = await import(P + '/src/relations.ts');
const { Index, pick, buildQuery } = await import(P + '/src/retrieve.ts');
const { LIMITS } = await import(P + '/src/context.ts');
const RELS = ['同事', '邻居', '房东', '老同学', '上司', '朋友', '线人', '医生', '律师', '表哥', '师傅', '客户'];
function trial(perChar: number) {
  const s: any = { version: 1, scenes: [], characters: [], hooks: [], facts: [], relations: [], nextHookId: 1 };
  const main = ['林晚', '周叙', '许医生'];
  for (const n of [...main, '林国栋']) s.characters.push({ name: n, traits: '', status: '', firstScene: 1, lastScene: 1 });
  s.relations.push({ a: '林国栋', b: '林晚', relation: '父亲', since: 2, evidence: '林国栋是林晚的父亲' });
  s.relations.push({ a: '周叙', b: '林晚', relation: '前男友', since: 3, evidence: '' });
  let k = 0, since = 4;
  for (let i = 0; i < perChar; i++) for (const m of main) {
    const name = '配角' + String.fromCharCode(0x4e00 + 200 + k++);
    s.characters.push({ name, traits: '', status: '', firstScene: since, lastScene: since });
    s.relations.push({ a: name, b: m, relation: RELS[k % RELS.length], since: since++, evidence: '' });
  }
  const items = relationItems(s, []);
  const idx = new Index(items);
  const q = buildQuery([{ text: '她在灯塔下想起死去的父亲', weight: 2 }, { text: main.join('\n'), weight: 3 }]);
  const r = pick(idx, { max: LIMITS.relations, query: q, pinned: relationPins(items, main) });
  const lines = r.lines.join('\n');
  console.log(`perChar=${perChar} pool=${items.length} used=${lines.length} father=${lines.includes('林国栋是林晚的父亲')} whys=${[...new Set(r.picks.map((p: any) => p.why))]}`);
}
for (const n of [8, 10, 12, 13, 14, 20]) trial(n);
