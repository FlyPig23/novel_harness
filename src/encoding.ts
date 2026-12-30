/**
 * 读作者交来的文本文件（旧稿、原稿、框架、开头、设定）时怎么解码。纯函数，不读写文件。
 *
 * 为什么不直接按 UTF-8 读：Node 遇到不是 UTF-8 的字节不报错，换成“�”接着读。中文 Windows 上记事本存的旧稿多半是 GBK，
 * 整本乱码照样切块、调用模型、存成场次，最后还报“导入完成”。所以这里一律严格解码，解不出来就报错，让作者说明编码。
 * 为什么不自己猜：Big5 的文件按 GB18030 也能“解出来”，得到的是另一种乱码。只把按 GB18030 读出来的头几个字给作者看，由作者判断。
 * 解码只认编码，不动文字：除了去掉开头的 BOM，换行、空格、缩进都原样留着（“原样收下”说的是一个字不改）。
 */
import { diagnostic } from './diagnostics.js';

/** 文件按要求的编码读不出来。消息里已经写了是哪个文件、该怎么办 */
export class EncodingError extends Error {}

const COMMON = 'utf-8、gb18030、gbk、big5、utf-16le';

/** 严格的解码器：遇到这种编码里没有的字节就抛错。这个 Node 不认识这种编码（标签写错了，或者是精简 ICU 的 Node）时返回 undefined */
function strict(encoding: string): TextDecoder | undefined {
  try {
    return new TextDecoder(encoding, { fatal: true });
  } catch (e) {
    if (e instanceof RangeError) return undefined;
    throw e;
  }
}

/** 解不出来返回 undefined。UTF-8 和 UTF-16 开头的 BOM 解码时就去掉了，别的编码（GB18030）的这里去掉 */
function decode(decoder: TextDecoder | undefined, bytes: Uint8Array): string | undefined {
  if (!decoder) return undefined;
  try {
    return decoder.decode(bytes).replace(/^\uFEFF/, '');
  } catch {
    return undefined;
  }
}

/** 给作者看的头几个字。从第一个不是英文的字开始：英文在哪种编码里都一样，看不出对错 */
function headOf(text: string): string {
  const from = Math.max(0, text.search(/[^\x00-\x7F]/));
  return [...text.slice(from, from + 120).trim().replace(/\s+/g, ' ')].slice(0, 24).join('');
}

/**
 * 不报错地解一遍以后，读不通的地方（“�”）是不是只有几处：是就返回有几处、第一处在第几行、是不是在文件末尾。
 * 坏一个字节会换出连着的两三个“�”，连着的算一处；数到第 6 处就不用再数了。正文太短的不算（几个字里坏一处，说不上“其余都读得通”）
 */
function fewBad(lenient: string): { bad: number; line: number; atEnd: boolean } | undefined {
  let bad = 0;
  for (const _ of lenient.matchAll(/\uFFFD+/g)) if (++bad > 5) break;
  if (!bad || bad > 5 || lenient.length < 200) return undefined;
  const first = lenient.indexOf('\uFFFD');
  return { bad, line: lenient.slice(0, first).split('\n').length, atEnd: !lenient.slice(first).replace(/^\uFFFD+/, '').trim() };
}

/**
 * 把文件的字节解成文字。file 只用在报错里。
 * 指定了 encoding 就按它严格解；没指定时，开头有 UTF-16 的 BOM 就按 UTF-16，其余按 UTF-8 严格解，解不出来不换别的编码再试。
 */
export function decodeUserText(bytes: Uint8Array, file: string, encoding?: string): string {
  const utf8 = () => decode(strict('utf-8'), bytes);
  if (encoding !== undefined) {
    const decoder = strict(encoding);
    if (!decoder) throw new EncodingError(diagnostic(`不认识的编码：${encoding}，常用的有 ${COMMON}`,
      `Unknown encoding ${encoding}. Try ${COMMON.replaceAll('、', ', ')}.`));
    // 文件本身就是合法的 UTF-8，里面还有汉字这样的多字节字符：几乎不可能同时是别的编码。
    // 照指定的编码硬解，短文件有时也“解得出来”（“设定：林晚是姐姐”按 GBK 读是“璁惧畾锛氭灄鏅氭槸濮愬”），所以不解
    if (decoder.encoding !== 'utf-8' && bytes.some((b) => b >= 0x80) && utf8() !== undefined) {
      throw new EncodingError(diagnostic(`${file} 本身是 UTF-8 编码的，不能按 ${encoding} 读。--encoding 对这一次读的每个文件都生效：`
        + '只有这一个文件就去掉 --encoding；几个文件编码不一样，就把不是 UTF-8 的那个先另存为 UTF-8。',
        `${file} is UTF-8. Remove --encoding ${encoding}. If the inputs use different encodings, convert them to UTF-8 first.`));
    }
    const text = decode(decoder, bytes);
    if (text === undefined) {
      // 编码说对了、只是坏了一两处（按字节数分卷的旧稿，末尾常常切在半个汉字上）：说清有几处、在哪，不让作者回头去怀疑编码。
      // 说错了编码也可能“只有几处读不通”（Big5 按 GBK 读就是这样），所以把头几个字给作者看，由作者判断
      const lenient = new TextDecoder(encoding).decode(bytes).replace(/^\uFEFF/, '');
      const few = fewBad(lenient);
      if (few) {
        throw new EncodingError(diagnostic(`${file} 按 ${encoding} 读只有 ${few.bad} 处读不通（第一处在第 ${few.line} 行${few.atEnd ? '，在文件末尾' : ''}），读出来的头几个字是“${headOf(lenient)}”。`
          + `读得通，就是文件里有几个字节坏了${few.atEnd ? '，或者文件不完整' : ''}：用编辑器按这种编码打开，把乱码的地方改好，另存为 UTF-8 再试。读不通就是别的编码（常用的有 ${COMMON}）。`,
          `${file} has ${few.bad} invalid sequences in ${encoding}. The first is on line ${few.line}${few.atEnd ? ' at the end of the file' : ''}. Preview “${headOf(lenient)}”. Check the encoding and repair the text before saving it as UTF-8.`));
      }
      throw new EncodingError(diagnostic(`${file} 按 ${encoding} 读不了：里面有这种编码里没有的字节。先确认文件是什么编码（常用的有 ${COMMON}），或者用编辑器另存为 UTF-8 再试。`,
        `${file} contains invalid ${encoding} bytes. Check the encoding or save the file as UTF-8.`));
    }
    return text;
  }

  // FF FE 00 00 是 UTF-32 的 BOM，开头两个字节和 UTF-16 的一样：按 UTF-16 读，每个字后面都会多一个空字符
  if (bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0 && bytes[3] === 0) {
    throw new EncodingError(diagnostic(`${file} 是 UTF-32 编码的，读不了。用编辑器另存为 UTF-8 再试。`,
      `${file} is UTF-32. Convert it to UTF-8 before importing.`));
  }
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : undefined;
  if (utf16) {
    const text = decode(strict(utf16), bytes);
    if (text === undefined) throw new EncodingError(diagnostic(`${file} 开头的标记说它是 UTF-16 编码的，但按 UTF-16 读不了（文件可能不完整）。用编辑器另存为 UTF-8 再试。`,
      `${file} has a UTF-16 marker but cannot be decoded as UTF-16. Check for missing bytes or save it as UTF-8.`));
    return text;
  }
  const text = utf8();
  if (text !== undefined) return text;

  const not = diagnostic(`${file} 不是 UTF-8 编码的文本，没有读入。`, `${file} is not valid UTF-8. `);
  const how = diagnostic(`知道它是什么编码，就加上 --encoding 说明（常用的有 ${COMMON}）；也可以用编辑器另存为 UTF-8 再试。`,
    `Pass --encoding with the source encoding (e.g. ${COMMON.replaceAll('、', ', ')}) or save the file as UTF-8.`);
  // 按 GB18030 读得出来的，把头几个字给作者看，由作者判断。
  // 精简 ICU 的 Node 没有 GB18030，这句提示就省掉
  const gb = decode(strict('gb18030'), bytes);
  if (gb !== undefined) {
    throw new EncodingError(diagnostic(`${not}看起来像 GBK/GB18030：按它读，头几个字是“${headOf(gb)}”，读得通就加上 --encoding gb18030 再运行一次。读不通就是别的编码：${how}`,
      `${not}This may be GBK/GB18030. Preview “${headOf(gb)}”. If correct, retry with --encoding gb18030. ${how}`));
  }
  // 绝大部分读得通、只有几处不行：多半是 UTF-8 的文件坏了几个字节，不是别的编码。以前这样的文件是带着几个乱码字读进来的，现在不读，要说清楚
  const few = fewBad(new TextDecoder('utf-8').decode(bytes));
  if (few) {
    throw new EncodingError(diagnostic(`${not}按 UTF-8 读只有 ${few.bad} 处读不通（第一处在第 ${few.line} 行），其余都读得通：多半是文件里有几个字节坏了。用编辑器打开，把乱码的地方改好，另存为 UTF-8 再试。`,
      `${not}Found ${few.bad} invalid UTF-8 sequences, starting on line ${few.line}. Repair the affected characters and save as UTF-8.`));
  }
  // GBK 的旧稿坏了一两处（末尾切在半个汉字上）：照样给出头几个字。加上 --encoding 也读不了（那里同样严格），所以让作者改好另存
  const gbLenient = strict('gb18030') ? new TextDecoder('gb18030').decode(bytes).replace(/^\uFEFF/, '') : undefined;
  const gbFew = gbLenient === undefined ? undefined : fewBad(gbLenient);
  if (gbFew) {
    throw new EncodingError(diagnostic(`${not}看起来像 GBK/GB18030，但有 ${gbFew.bad} 处读不通（第一处在第 ${gbFew.line} 行${gbFew.atEnd ? '，在文件末尾' : ''}）：按它读，头几个字是“${headOf(gbLenient!)}”。`
          + `读得通，就是文件里有几个字节坏了${gbFew.atEnd ? '，或者文件不完整' : ''}：用编辑器按 GB18030 打开，把乱码的地方改好，另存为 UTF-8 再试。读不通就是别的编码：${how}`,
      `${not}GBK/GB18030 decoding found ${gbFew.bad} invalid sequences, starting on line ${gbFew.line}${gbFew.atEnd ? ' at the end of the file' : ''}. Preview “${headOf(gbLenient!)}”. Check for corruption. ${how}`));
  }
  throw new EncodingError(`${not}${how}`);
}
