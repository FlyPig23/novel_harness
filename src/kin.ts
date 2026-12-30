/**
 * 亲属称呼表：一个称呼是哪种亲戚。称呼检查（address.ts）和记人物关系（relations.ts）都要用，
 * 单独放一个文件，免得那两个文件互相引用。
 */

/**
 * 称呼 → 从“我”出发怎么走到这个人：F 父亲、M 母亲、B 兄弟、Z 姐妹、S 儿子、D 女儿、H 丈夫、W 妻子。
 * 比如二叔是 FB（父亲的兄弟），外公是 MF。表哥有几种走法（姑姑、舅舅、姨的儿子），用空格隔开。
 */
export const KIN: [string, string][] = [
  ['F', '爸 爸爸 父亲 爹 爹爹 老爸 老爹 阿爸'],
  ['M', '妈 妈妈 母亲 娘 老妈 老娘 阿妈'],
  ['S', '儿子'], ['D', '女儿'],
  ['B', '哥 哥哥 弟 弟弟 兄 兄长'], ['Z', '姐 姐姐 妹 妹妹'],
  ['H', '丈夫 老公'], ['W', '妻子 老婆 太太'],
  ['FF', '爷爷 爷 祖父'], ['FM', '奶奶 祖母'], ['MF', '外公 姥爷 外祖父'], ['MM', '外婆 姥姥 外祖母'],
  ['SS', '孙子'], ['SD', '孙女'], ['DS', '外孙'], ['DD', '外孙女'],
  ['FB', '叔 叔叔 叔父 伯 伯伯 伯父'], ['FZ', '姑 姑姑 姑妈 姑母'], ['MB', '舅 舅舅 舅父'], ['MZ', '姨 姨妈 姨母'],
  ['FBW', '婶 婶婶 婶子 婶娘 伯母'], ['FZH', '姑父 姑丈'], ['MBW', '舅妈 舅母'], ['MZH', '姨父 姨丈'],
  ['BS HBS WBS', '侄子 侄儿'], ['BD HBD WBD', '侄女'], ['ZS HZS WZS', '外甥'], ['ZD HZD WZD', '外甥女'],
  ['FBS', '堂哥 堂弟 堂兄'], ['FBD', '堂姐 堂妹'],
  ['FZS MBS MZS', '表哥 表弟 表兄'], ['FZD MBD MZD', '表姐 表妹'],
  ['BW', '嫂 嫂子 弟媳 弟妹'], ['ZH', '姐夫 妹夫'],
  ['HF', '公公'], ['HM', '婆婆'], ['WF', '岳父 丈人 老丈人'], ['WM', '岳母 丈母娘'],
  ['DH', '女婿'], ['SW', '儿媳 儿媳妇'],
];
export const KIN_PATHS = new Map<string, string[]>();
for (const [paths, terms] of KIN) for (const t of terms.split(' ')) KIN_PATHS.set(t, paths.split(' '));

/** 排行：二叔、小姑、大伯、三舅 */
const RANK = /^[大二三四五六七八九十小老幺]/;
/**
 * 父母、祖辈、配偶和配偶的父母前面不带排行：带了就是另一种亲戚（二爷爷是爷爷的兄弟、大娘是伯母、小妈是继母、二太太是另一房）
 * 或者根本不是亲戚（老爷、大爷、老太太）。以前都按去掉排行的称呼算，二爷爷成了亲爷爷，真正的爷爷反而记不进去。
 * 这些称呼表里没有对应的走法，不当亲属称呼；“老爸”“老妈”“老娘”“老婆”“老公”“老丈人”是表里的整词，不走这里。
 */
const NO_RANK = new Set(['F', 'M', 'FF', 'FM', 'MF', 'MM', 'H', 'W', 'HF', 'HM', 'WF', 'WM']);

/**
 * “老”加在这些称呼前面只是说上了年纪，还是同一个人：老父亲、老母亲、老祖母、老岳父、老丈母娘。照去掉“老”的称呼算，不带排行。
 * “老爷爷”“老奶奶”“老公公”“老婆婆”多半是叫不认识的老人，“老爷”“老太太”不是亲戚，不在这里。
 */
const OLD_SAME = new Set(['父亲', '母亲', '祖父', '祖母', '外公', '外婆', '外祖父', '外祖母', '岳父', '岳母', '丈母娘']);

export interface Term { rank?: string; base: string; paths: string[] }

// English often leaves the side of the family unspecified. Keep every valid
// path rather than choosing a maternal or paternal branch to fill the tree.
export const englishKin = new Map<string, Term>();
for (const [paths, terms] of [
  ['F', 'father|dad|daddy|papa|pa'], ['M', 'mother|mom|mum|mama|mommy|mummy|ma'],
  ['F M', 'parent'], ['S', 'son'], ['D', 'daughter'], ['S D', 'child'],
  ['B', 'brother|bro'], ['Z', 'sister|sis'], ['B Z', 'sibling'],
  ['B', 'older brother|elder brother|big brother'], ['Z', 'older sister|elder sister|big sister'],
  ['B', 'younger brother|little brother'], ['Z', 'younger sister|little sister'],
  ['H', 'husband'], ['W', 'wife'], ['H W', 'spouse'],
  ['FF MF', 'grandfather|grandpa|granddad|grandad|gramps'], ['FM MM', 'grandmother|grandma|granny|nana|gran'],
  ['FF', 'paternal grandfather'], ['MF', 'maternal grandfather'], ['FM', 'paternal grandmother'], ['MM', 'maternal grandmother'],
  ['SS DS', 'grandson'], ['SD DD', 'granddaughter'],
  ['FB MB FZH MZH', 'uncle'], ['FZ MZ FBW MBW', 'aunt|auntie|aunty'],
  ['FB', 'paternal uncle'], ['FZ', 'paternal aunt'], ['MB', 'maternal uncle'], ['MZ', 'maternal aunt'],
  ['BS ZS', 'nephew'], ['BD ZD', 'niece'], ['FBS FBD FZS FZD MBS MBD MZS MZD', 'cousin'],
  ['HF WF', 'father-in-law'], ['HM WM', 'mother-in-law'], ['HB WB ZH', 'brother-in-law'],
  ['HZ WZ BW', 'sister-in-law'], ['DH', 'son-in-law'], ['SW', 'daughter-in-law'],
] as const) {
  const aliases = terms.split('|');
  for (const name of aliases) englishKin.set(name, { base: aliases[0]!, paths: paths.split(' ') });
}

/** 称呼拆成排行和称呼本身：“二叔”是 { rank: '二', base: '叔' }。不是亲属称呼返回 undefined。 */
export function parseTerm(form: string): Term | undefined {
  if (/[a-z]/i.test(form)) return englishKin.get(form.toLowerCase());
  const p = KIN_PATHS.get(form);
  if (p) return { base: form, paths: p };
  if (RANK.test(form) && form.length >= 2) {
    const q = KIN_PATHS.get(form.slice(1));
    if (q && form[0] === '老' && OLD_SAME.has(form.slice(1))) return { base: form.slice(1), paths: q };
    if (q && !q.some((path) => NO_RANK.has(path))) return { rank: form[0]!, base: form.slice(1), paths: q };
  }
  return undefined;
}

/** 这个称呼是哪种亲戚；不是亲属称呼返回 undefined。 */
export function kinPaths(term: string): string[] | undefined {
  return parseTerm(term)?.paths;
}
