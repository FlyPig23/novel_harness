// Stats over generated eval books (read-only): growth rates per scene.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { characterLine, hookLine, chunkParagraphs } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/retrieve.ts';
const root = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs';
for (const run of await readdir(root)) {
  for (const b of await readdir(join(root, run)).catch(() => [])) {
    const dir = join(root, run, b);
    let st: any;
    try { st = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8')); } catch { continue; }
    const n = st.scenes.length;
    const open = st.hooks.filter((h: any) => h.status === 'open');
    const lines = st.characters.map((c: any) => characterLine(c).length).sort((a: number, b: number) => b - a);
    const maxAliases = Math.max(0, ...st.characters.map((c: any) => c.aliases?.length ?? 0));
    // paragraph lengths
    let paras = 0, longParas = 0, chunks = 0, longChunks = 0;
    for (const s of st.scenes) {
      const t = (await readFile(join(dir, 'scenes', String(s.index).padStart(4, '0') + '.txt'), 'utf8')).trim();
      for (const p of t.split('\n').map((x: string) => x.trim()).filter(Boolean)) { paras++; if (p.length > 200) longParas++; }
      for (const c of chunkParagraphs(t)) { chunks++; if (c.length > 200) longChunks++; }
    }
    const hookLen = open.length ? Math.round(open.map((h: any) => hookLine(h).length).reduce((a: number, b: number) => a + b, 0) / open.length) : 0;
    const factLen = st.facts.length ? Math.round(st.facts.map((f: any) => f.text.length + 3).reduce((a: number, b: number) => a + b, 0) / st.facts.length) : 0;
    const sumLen = Math.round(st.scenes.map((s: any) => s.summary.length + 8).reduce((a: number, b: number) => a + b, 0) / n);
    console.log(`${run}/${b}: scenes=${n} chars=${st.characters.length} openHooks=${open.length}/${st.hooks.length} facts=${st.facts.length} rel=${(st.relations ?? []).length} | charLine max=${lines[0]} top3=${lines.slice(0,3)} maxAliases=${maxAliases} | avg hookLine=${hookLen} factLine=${factLen} sumLine=${sumLen} | paras>200: ${longParas}/${paras} chunks>200: ${longChunks}/${chunks}`);
  }
}
