// impact check: more ordinary phrases, default maxRetries=2 flow, and a candidate narrower regex
import { leakedNotes } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/text.ts';
import { writeNextScene } from '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/src/pipeline.ts';
import { fakeLlm, longBook, plan, extract, clean, noIssues } from '/private/tmp/claude-501/-Users-hangxiaozhu-Desktop-set-up/a9995008-cb3d-4859-8728-4e88ebe0cbf9/scratchpad/bughunt-a/lib.mts';

const phrases = ['她递上文件夹。', '石碑上刻着文字，碑上文字早已模糊。', '晚上文静回来了。', '马上文件就到。', '他把照片贴上文档。', '前文已确立周叙即“蓝衣”。', '上文提到的那枚纽扣。', 'H81的谜团在此刻有了着落。', '他住在H302宿舍。'];
for (const t of phrases) console.log(JSON.stringify(leakedNotes(t).map((l) => l.kind)), '<-', t);

const narrowFront = /(?:前文|上文)(?=[已提所中里确说写交设的])/g;
const narrowH = /(?<![A-Za-z0-9])H\d{1,4}(?![\dA-Za-z])/g;
const fp = ['信纸上文字已经洇开', '桌上文件散了一地', '之前文件袋', '皇上文武双全', '目前文物局', '晚上文思泉涌', '她递上文件夹', '晚上文静回来了'];
const tp = ['前文已确立周叙即“蓝衣”', '上文提到的那枚纽扣', '前文中说过'];
console.log('narrow 前文 false hits:', fp.filter((t) => t.match(narrowFront)).length, '/', fp.length, ' true hits:', tp.filter((t) => t.match(narrowFront)).length, '/', tp.length);
console.log('narrow H:', ['H2O', 'H7N9', 'H1N1', 'H81的谜团', 'H4中关于'].map((t) => `${t}=${!!t.match(narrowH)}`).join(' '));

// default config maxRetries=2: draft1 flagged by 信纸上文字, draft2 has 2 contradictions, draft3 clean
const fine = clean.replace('她转身回到客厅。', '她转身回到客厅。信纸上文字已经洇开，只剩下半个“塔”字。');
const wrongBoth = clean.replace('思绪飘回了十二年前。', '思绪飘回了十年前。').replace('她转身回到客厅。', '她转身回到客厅。周叙上周还来家里吃过饭，碗还没洗。');
const yearsIssue = { fact: '那是十二年前失踪的妹妹，林晓', evidence: '思绪飘回了十年前', reason: '开头说失踪了十二年', verdict: '矛盾' };
const dinnerIssue = { fact: '也是她发誓这辈子不会再联系的人', evidence: '周叙上周还来家里吃过饭', reason: '发誓不再联系却上周来吃饭', verdict: '矛盾' };
{
  const book = await longBook(1, { maxRetries: 2 });
  const { llm } = fakeLlm([JSON.stringify(plan), fine, wrongBoth, JSON.stringify({ checks: [yearsIssue, dinnerIssue] }), clean, noIssues, JSON.stringify(extract)]);
  const report = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('default retries, calls:', llm.calls.map((c) => c.step).join(' '), '| saved attempt', report.chosenAttempt, '| saved has 十年前:', (await book.sceneText(2)).includes('十年前'));
}
// draft1 flagged, draft2 clean: only cost is an extra write
{
  const book = await longBook(1, { maxRetries: 2 });
  const { llm } = fakeLlm([JSON.stringify(plan), fine, clean, noIssues, JSON.stringify(extract)]);
  const report = await writeNextScene(book, llm, { sceneChars: 500 });
  console.log('flagged then clean, calls:', llm.calls.map((c) => c.step).join(' '), '| saved attempt', report.chosenAttempt);
}
// every draft contains the innocuous phrase (e.g. plot-central inscription): all 3 written, best saved with a warning
{
  const book = await longBook(1, { maxRetries: 2 });
  const steps: string[] = [];
  const { llm } = fakeLlm([JSON.stringify(plan), fine, fine, fine, noIssues, JSON.stringify(extract)]);
  const report = await writeNextScene(book, llm, { sceneChars: 500, onEvent: (e) => { if (e.type === 'step') steps.push(e.text); } });
  console.log('all flagged, calls:', llm.calls.map((c) => c.step).join(' '), '| saved attempt', report.chosenAttempt, '| warning:', steps.filter((s) => s.startsWith('注意')).length);
}
