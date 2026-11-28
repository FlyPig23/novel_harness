import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels, fauxAssistantMessage, fauxProvider } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/node_modules/@earendil-works/pi-ai/dist/index.js';
import { Book } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/book.ts';
import { Llm } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/llm.ts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';

let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pool = '的一是不了人我在有他这中大来上国个到说们为子和你地出道也时年得就那要下以生会自着去之过家学对可她里后小么心多天而能好都然没日于起还发成事只作当想看文无开手十用主行方又如前所本见经头面公同三已老从动两长知民样现分将外但身些与高意进把法此实回二理美点月明其种声全工己话儿者向情部正名定女问力机给等几很业最间新什打便位因重被走电四第门相次东政海口使教西再平真听世气信北少关并内加化由却代军产入先山五太水万市眼体别处总才场师书比住员九笑性通目华报立马命张活难神数件安表原车白应路期叫死常提感金何更反合放做系计或司利受光王果亲界及今京务制解各任至清物台象记边共风战干接它许八特觉望直服毛林题建南度统色字请交爱让认算论百吃义科怎元社术结六功指思非流每青管夫连远资队跟带花快条院变联言权往展该领传近留红治决周保达办运武半候七必城父强步完革深区即求品士转量空甚众技轻程告江语英基派满式李息写呢识极令黄德收脸钱党倒未持取设始版双历越史商千片容研像找友孩站广改议形委早房音火际则首单据导影失拿网香似斯专石若兵弟谁校读志飞观争究包组造落视济喜离虽坏兴切团米精息';
function text(n: number) {
  let s = '';
  let para = 0;
  while (s.length < n) {
    s += `【W${String(para++).padStart(3, '0')}】`;
    for (let k = 0; k < 8; k++) { for (let j = 0; j < 18; j++) s += pool[Math.floor(rnd() * pool.length)]; s += '。'; }
    s += '\n';
  }
  return s.trim();
}
const plan = { goal: '林晚翻看旧物', beats: ['她翻出日记'], characters: [], newCharacter: '', advanceHooks: [], mustAvoid: [], ending: '她合上日记' };
const EX = JSON.stringify({ summary: '林晚翻看旧物。', characters: [], newHooks: [], resolvedHooks: [], facts: [], relations: [] });
const dir = await mkdtemp(join(tmpdir(), 'nh-a8w-'));
const book = await Book.create(dir, 'a8w', { sceneChars: 4000 });
const scene = text(7200);
const faux = fauxProvider(); const models = createModels(); models.setProvider(faux.provider);
faux.setResponses([JSON.stringify(plan), scene, JSON.stringify({ checks: [] }), EX].map((r) => fauxAssistantMessage(r)));
const llm = new Llm(models, faux.getModel(), true);
const events: string[] = [];
const r = await writeNextScene(book, llm, { onEvent: (e: any) => { if (e.type !== 'delta') events.push(e.type + ':' + (e.text ?? JSON.stringify(e.problems ?? ''))); } });
const tags = [...scene.matchAll(/【W(\d+)】/g)].map((m) => m[1]);
for (const step of ['check-1', 'extract']) {
  const c = llm.calls.find((c) => c.step === step)!;
  const seen = new Set([...c.prompt.matchAll(/【W(\d+)】/g)].map((m) => m[1]));
  console.log(step, 'paragraphs seen', seen.size, '/', tags.length);
}
console.log('saved chars', r.chars, 'attempts', r.attempts.length, 'problems', JSON.stringify(r.attempts.map((a) => a.problems)));
console.log('events', events.join(' | '));
const ctx = JSON.parse(await readFile(join(r.runDir, 'context.json'), 'utf8'));
console.log('trace scene', JSON.stringify(ctx.extract.find((t: any) => t.name === 'scene')), JSON.stringify(ctx.check?.find((t: any) => t.name === 'scene')));
