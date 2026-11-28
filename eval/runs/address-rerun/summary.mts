// 每本书逐场列出：写了几版、存了哪一版、每一版查出的称呼和矛盾、重写提示里“各人该怎么叫”那句、提取时不收的人物关系（不调用模型）
// 在项目根目录运行：npx tsx eval/runs/address-rerun/summary.mts <书的文件夹>...
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const LEAD = '称呼各叫各的，不要跟着别人改：';

for (const arg of process.argv.slice(2)) {
  const dir = resolve(arg);
  const t = { scenes: 0, versions: 0, allFailed: 0, savedAddr: 0, savedAddrScenes: 0, addrRetries: 0, guided: 0 };
  console.log(`== ${arg}`);
  for (const run of (await readdir(join(dir, 'runs'))).filter((r) => r.includes('scene-')).sort()) {
    const rd = join(dir, 'runs', run);
    const rep = JSON.parse(await readFile(join(rd, 'report.json'), 'utf8'));
    const calls: { step: string; prompt: unknown }[] = JSON.parse(await readFile(join(rd, 'calls.json'), 'utf8'));
    const n = rep.attempts.length;
    t.scenes++; t.versions += n;
    if (rep.attempts.every((a: any) => a.problems.length)) t.allFailed++;
    console.log(`  s${rep.index} 存第 ${rep.chosenAttempt} 版 / 共 ${n} 版`);
    for (const a of rep.attempts) {
      const addr = (a.issues ?? []).filter((i: any) => i.type === '称呼');
      const contra = (a.issues ?? []).filter((i: any) => i.type !== '称呼');
      const prompt = JSON.stringify(calls.find((c) => c.step === `write-${a.attempt}`)?.prompt ?? '');
      const g = prompt.indexOf(LEAD);
      const guide = g < 0 ? '' : prompt.slice(g + LEAD.length).split(/。|\\n/)[0];
      if (guide) t.guided++;
      if (a.attempt < n && addr.length) t.addrRetries++;
      if (a.attempt === rep.chosenAttempt && addr.length) { t.savedAddr += addr.length; t.savedAddrScenes++; }
      const codes = a.problems.filter((p: string) => !/^(和前文矛盾|称呼不对)/.test(p));
      const checked = a.issues ? `称呼 ${addr.length}、矛盾 ${contra.length}` : '代码检查没过，没查称呼和矛盾';
      console.log(`    v${a.attempt}${a.attempt === rep.chosenAttempt ? '*' : ' '} ${checked}${codes.length ? `、${codes.join('、')}` : ''}`
        + (guide ? `\n       提示：${guide}` : ''));
      for (const claim of new Set(addr.map((i: any) => i.claim))) console.log(`       · ${claim}`);
    }
    for (const r of rep.rejected.filter((x: any) => x.kind === '人物关系')) console.log(`    不收：${r.text}（${r.reason}）`);
  }
  console.log(`  合计：${t.scenes} 场 ${t.versions} 版；三版都没过 ${t.allFailed} 场；因称呼重写 ${t.addrRetries} 次；提示里写了各人怎么叫 ${t.guided} 次；保存的正文里查出叫错 ${t.savedAddrScenes} 场 ${t.savedAddr} 处`);
}
