/** Render only tool notices. Manuscript, answers, quotes and user notes are opaque. */
import { diagnosticText } from './diagnostics.js';
import type { Action } from './session.js';
import type { Rejected } from './pipeline.js';
import { countChars } from './text.js';

export const CHAT_HELP = `直接输入这一场的方向，就写下一场，比如“让林晚去灯塔”。以问号结尾就是提问，比如“林晚现在知道哪些事？”
命令：
  /讨论 想法         和模型商量写法，不写入书稿。接着输入可追问，/end 退出讨论
  /next [方向]      写下一场（不给方向就让模型按前文发挥）
  /rewrite [方向]   撤回最后一场再重写；不给方向就沿用原来的
  /undo            撤回最后一场（正文移到 trash/）
  /polish 文件 [要求]  你自己写了下一场：照你的原稿润色，只改文字，不改内容
  /expand 文件 [要求]  你写了下一场的框架：照框架扩写成完整的一场，不加框架里没有的情节
  /keep 文件          你自己写的下一场原样收下，只记人物、悬念和事实
                   网页里点“我来写这一场”。输入 /rewrite 只改第二段 可以在当前版本上改。指定原稿时用 /rewrite 只改原稿第二段。
  /ask 问题         根据人物、悬念、事实和摘要回答，不读全文
  /写法 [偏好]      添加一条本书写法，不带文字就查看。可编辑 style.md
  /focus 文字       改“当前重点”，之后每一场都会参考
  /genre-check [起-止]  按题材约定检查已经写好的场次、悬念和事实（比如 /genre-check 14-22）；没变的场次沿用上次的结果
  /status          查看人物、悬念、事实和最近几场
  /find 文字        找事实和悬念，写着的和删掉的都找；也可以写悬念编号（H3）或者“第12场”
  /remove 文字      删掉记错的事实或悬念：写悬念编号，或者这一条里的几个字。只对上一条才删，正文不动
  /putback [文字]   把删掉的放回去，写法同上；不带字就列出删掉的
  /help            显示这段说明`;

const CHAT_HELP_EN = `Type a direction to write the next scene, or end a question with a question mark.
Try “What did Mara know by scene 4?”

  /discuss idea            Talk through ideas without saving a scene. Follow up or type /end to leave.
  /next [direction]        Continue the story
  /rewrite [direction]     Rewrite the last scene. “Only edit paragraph 2” works on the current version.
  /undo                    Move the last scene to trash/ and restore the previous state
  /polish file [notes]     Edit a scene without changing its events
  /expand file [notes]     Write a scene from your outline
  /keep file               Save your draft verbatim and update memory
  /ask question            Ask about the book
  /style [rule]            Append a preference for this book, or list rules. Edit style.md to remove one.
  /focus text              Set the focus for upcoming scenes
  /genre-check [14-22]     Check the whole book or a range against the genre rules
  /status                  Review the cast, open threads, facts and recent scenes
  /find text               Find records by phrase, thread ID (H3) or scene (scene 12)
  /remove text             Remove one matching fact or thread from memory
  /putback [text]          Restore a record, or list removed records if no text is given
  /help                    Show these commands

Quote file names that contain spaces. Press Ctrl-D to exit.`;

/** The shared pipeline also feeds the web editor. Format its notices here, never the manuscript stream. */
export function englishNotice(text: string): string {
  if (text === CHAT_HELP) return CHAT_HELP_EN;
  const notices: Record<string, string> = {
    '辅助检索没有拿到可用结果，沿用原文检索。': 'Using manuscript search because the optional selector was unavailable.',
    '写作': 'Writing', '润色': 'Polishing', '扩写': 'Expanding',
    '检查和前文有没有矛盾': 'Checking continuity',
    '提取人物、悬念和事实': 'Extracting characters, threads and facts',
    '上一版只有一个段落需要改，保留其他段落。': 'Revising one paragraph and keeping the rest.',
    '没有拿到可单独替换的一段，按原要求重新写。': 'No usable replacement paragraph. Retrying the full scene.',
    '已去掉指定末句前多出的引导语，保留作者原话。': 'Removed the added lead-in to your closing line.',
    '已在作者指定的末句停笔，省去模型在这句话后面续写的部分。': 'Stopped at your closing line.',
    '当前重点已更新，之后每一场都会参考。': 'Focus updated for future scenes.',
    '没有删掉的事实和悬念。': 'No removed facts or threads.',
    '来电时写明接到的是外线电话。': 'Identify the incoming call as external.',
    '来电时写明接到的是内线电话。': 'Identify the incoming call as internal.',
    '写到长度上限被截断': 'Truncated at the length limit',
    '这本书还没有任何一场，没有可以撤回的': 'No scenes to undo.',
    '最后一场不是写出来的（或者还没有任何一场），没有可以重写的': 'Only a generated scene can be rewritten.',
    '没有收到原稿：要收下的文字是空的。': 'The draft is empty.',
    '输入为空。写下一场请输入方向，或者用 /next。': 'Enter a direction or use /next.',
    '/focus 后面要写新的当前重点': 'Use /focus followed by the new focus.',
    '/ask 后面要写问题': 'Use /ask followed by a question.',
  };
  if (Object.hasOwn(notices, text)) return notices[text];
  if (text.startsWith('从前文找回：') || text.startsWith('计划里的')) {
    const labels: Record<string, string> = { 人物认知: 'perspectives', 剧情变化: 'plot changes', 人物: 'characters',
      悬念: 'threads', 事实: 'facts', 摘要: 'summaries', 原文: 'passages', 选择: 'choice', 代价: 'cost', 结果: 'result' };
    return text.replace(/^从前文找回：/, 'Retrieved — ').replace(/^计划里的(.+)未找到成稿证据，可在本场阅读器中核对。$/, 'No evidence in the draft for the planned $1. Review the scene.')
      .replace(/人物认知|剧情变化|人物|悬念|事实|摘要|原文|选择|代价|结果/g, (name) => labels[name]).replaceAll(' 条', '').replaceAll('、', ', ');
  }
  if (/^(?:已删掉|已放回去：|删掉的有 |“.+”(?:对上了|已经删掉了))/.test(text)) {
    return text.split('\n').map((line) => line
      .replace(/^已删掉/, 'Removed — ').replace(/^已放回去：/, 'Restored — ')
      .replace(/^之后的规划、写作和检查不再用它，.+$/, 'Manuscript unchanged. To restore this record, use /putback with its ID or a phrase.')
      .replace(/^删掉的有 (\d+) 条.+$/, 'Removed records ($1). Use /putback with an ID or a phrase to restore one.')
      .replace(/^编号从 (\S+) 换成了 (\S+)：.+$/, 'Reassigned $1 to $2 after an edit or undo.')
      .replace(/^“(.+)”已经删掉了，.+$/, '“$1” has already been removed.')
      .replace(/^“(.+)”对上了 (\d+) 条，.+$/, '“$1” matched $2 records. Nothing changed. Try a longer phrase or an ID.')
      .replace(/^文字一样、.+比如：第(\d+)场 (.+)$/, 'Specify the scene to distinguish duplicates, e.g. scene $1 $2')
      .replace(/^(  |Removed — |Restored — )事实，第 (\d+) 场：/, '$1Fact, scene $2 — ')
      .replace(/^(  |Removed — |Restored — )悬念 (\S+)（第 (\d+) 场，第 (\d+) 场已解决）：/, '$1$2, scene $3 (resolved in scene $4) — ')
      .replace(/^(  |Removed — |Restored — )悬念 (\S+)（第 (\d+) 场）：/, '$1$2, scene $3 — ')
      .replace(/^  ……还有 (\d+) 条.+$/, '  $1 more records. Narrow your search.')).join('\n');
  }
  const kept = /^已原样收下：第 (\d+)(?:–(\d+))? 场(?:（太长，分成了 \d+ 场）)?，共 (\d+) 字，正文一个字没改。记下了人物、悬念和事实(?:，有 (\d+) 条没通过核对、没有记)?。$/.exec(text);
  if (kept) return 'Saved ' + (kept[2] ? 'scenes ' + kept[1] + '–' + kept[2] : 'scene ' + kept[1])
    + ' verbatim (' + kept[3] + ' characters). Updated characters, threads and facts.'
    + (kept[4] ? ' Skipped ' + kept[4] + ' unverified records.' : '');
  // Stop at the first match. Text supplied by authors or models can itself resemble another label.
  const formats: [RegExp, string][] = [
    [/^没有找到带“(.+)”的事实或悬念，.+$/, 'No matches for “$1”. Use /find to search.'],
    [/^删掉的里面没有带“(.+)”的事实或悬念，.+$/, 'No removed records matching “$1”. Use /putback to list them.'],
    [/^规划第 (\d+) 场$/, 'Planning scene $1'],
    [/^润色第 (\d+) 场：原稿 (\d+) 字$/, 'Polishing scene $1 from a $2-character draft'],
    [/^扩写第 (\d+) 场：框架 (\d+) 字，写到约 (\d+) 字$/, 'Expanding scene $1 from $2 to about $3 characters'],
    [/^目标：/, 'Goal — '],
    [/^按作者要求补选了 (\d+) 条已有记录。$/, 'Selected $1 additional records for this direction.'],
    [/^用到的词条：/, 'Glossary entries — '],
    [/^重(?:写|新润色|新扩写)（第 (\d+) 版）$/, 'Revising (draft $1)'],
    [/^第 (\d+) 版没过代码检查，.+$/, 'Checking draft $1 for consistency before saving.'],
    [/^修订建议：/, 'Suggested revision — '],
    [/^这一场内部重复 (.+)$/, 'Repetition $1'],
    [/^和前文重合 (.+)$/, 'Overlap $1'],
    [/^只有 (\d+) 字$/, 'Too short ($1 characters)'],
    [/^照抄前文连续 (\d+) 字$/, 'Copied $1 consecutive characters from earlier scenes'],
    [/^和前文矛盾 (\d+) 处$/, '$1 possible contradictions'],
    [/^计划中有悬念没找到推进证据，仍待跟进：/, 'No evidence of progress on these threads — '],
    [/^导入第 (\d+)\/(\d+) 块（(\d+) 字）$/, 'Importing chunk $1/$2 ($3 characters)'],
    [/^这份稿子(?:的 \d+ 块)?已经全部在书里.+$/, 'Manuscript already imported. Use keep to append a second copy.'],
    [/^前 (\d+) 块已经在书里.+从第 (\d+) 块接着导。.+$/, 'Skipped $1 existing chunks. Resuming at chunk $2.'],
    [/^“(.+)”和“(.+)”是同一个人，合成一条：.+$/, 'Merged “$1” into “$2”.'],
    [/^已撤回第 (\d+) 场，正文移到了 /, 'Undid scene $1. Text moved to '],
    [/^已撤回第 (\d+) 场，(?:开始重写|照你的原稿重新润色|照你的原稿重新扩写)(?:，(?:方向|要求)：)?/, 'Rewriting scene $1. '],
    [/^不认识的命令：\/(.+?)。输入 .+$/, 'Unknown command /$1. Type /help for commands.'],
    [/^\/find 后面要写.+$/, 'Use /find with a phrase, a thread ID or a scene number.'],
    [/^\/(\S+) 后面要写悬念编号.+$/, 'Use /$1 with a thread ID or at least two characters.'],
    [/^(?:看不懂范围|范围的开头比结尾大).+$/, 'Use a scene range such as 14-22, 23- or 23.'],
    [/^这本书还没有正文，作者意图和当前重点都没写[\s\S]*$/, 'Give the first scene a direction or add a premise in intent.md.'],
    [/^要重写的是全书的第一场[\s\S]*$/, 'Scene 1 is unchanged. Give a new direction or add a premise in intent.md.'],
  ];
  for (const [pattern, format] of formats) if (pattern.test(text)) return text.replace(pattern, format);
  return otherNotice(text);
}

export function englishAction(action: Action): string {
  switch (action.type) {
    case 'assist': return ({ polish: 'Polish draft', expand: 'Expand outline', keep: 'Keep draft' })[action.mode]
      + ' (' + countChars(action.draft) + ' characters)' + (action.note ? ' — ' + action.note : '');
    case 'next': case 'rewrite': return (action.type === 'next' ? 'Write next scene' : 'Rewrite last scene')
      + (action.direction ? ' — ' + action.direction : '');
    case 'discuss': return 'Discussion · manuscript unchanged';
    case 'end': return 'End discussion';
    case 'ask': return 'Ask — ' + action.question;
    case 'style': return action.text ? 'Add a style note' : 'View style notes';
    case 'focus': return 'Set focus — ' + action.text;
    case 'find': return 'Find — ' + action.text;
    case 'remove': return 'Remove — ' + action.text;
    case 'putBack': return action.text ? 'Restore — ' + action.text : 'List removed records';
    case 'genreCheck': return 'Check genre rules' + (action.from ? ' for scenes ' + action.from + '–' + (action.to ?? 'end') : '');
    case 'undo': return 'Undo last scene';
    case 'status': return 'Book status';
    case 'help': return 'Help';
  }
}


const recordNames = new Map(Object.entries({
  人物: 'character', 事实: 'fact', 人物关系: 'relationship', 新悬念: 'thread', 已解决的悬念: 'resolution',
  摘要: 'summary', 证据核对: 'evidence check', 变更: 'change', 规划里的人物: 'planned character',
  规划里的悬念: 'planned thread', 别名: 'alias', 因果: 'cause and effect', 悬念变化: 'thread update', 称呼: 'form of address',
}));

const reasons = new Map(Object.entries({
  '正文里没有这个名字': 'Name absent from the manuscript.',
  '成稿未支持这一悬念或其前提': 'The scene does not support this open question or its premise.',
  '独立核对未能确认这条结论': 'Independent review could not confirm this.',
  '没有这个未解决的悬念编号': 'No open thread with this ID.',
  '集体称谓不能用来认定一个人': 'A group label cannot identify one individual.',
  '数字或日期和正文对不上': 'The number or date differs from the text.',
  '数字或日期和正文对不上，改用正文开头代替': 'A number or date differs from the text. Using the opening passage.',
  '含未核实的结论，改用原文': 'Unverified conclusion. Using the original passage.',
  '只有编号，没有答案和原文依据': 'Missing answer and evidence.',
  '名字只有一个字，分不清是谁': 'Single-character names are ambiguous.',
  '不是已有人物（新人物只能写在 newCharacter 里）': 'New characters belong in newCharacter.',
  '不是这次提供的旧悬念': 'This thread was outside the review context.',
  '两个名字不都是这一场里出现的已知人物': 'Both people must be known and named in this scene.',
  '两边是同一个人': 'Both names refer to the same person.',
  '人物或内容和所引原文对不上': 'The character or event differs from the quoted passage.',
  '仅凭人物说法或猜想不能推翻旧答案': 'A claim or guess cannot overturn a previous answer.',
  '写了几种可能，正文没有交代清楚': 'The text leaves several possibilities open.',
  '分别属于两个已经记录的对象': 'The two names already belong to different entries.',
  '原句只用代词，保留未证实的原话，不认定主语': 'Pronoun only. Keeping the quote without assigning a subject.',
  '原句只用代词，找不到唯一对应的主语': 'The pronoun has no unique referent.',
  '原文没有明确写出这两个名称属于同一地点或物件': 'The text does not establish a shared place or object.',
  '变化必须是引文中的原话': 'The update must appear verbatim in the quote.',
  '只找到人物的反应，没有找到他相信或知晓的内容': 'A reaction alone does not establish knowledge or belief.',
  '同一问的重复变化': 'Duplicate update to this question.',
  '后来才出现的亲属称呼不记，要看是谁在叫': 'The kinship term depends on the speaker.',
  '年纪或排行和已经记下的相反': 'Age or seniority conflicts with an earlier record.',
  '引号里的话没有说出口，不能据此确认说法、知情或事实': 'Unspoken words cannot establish claims, knowledge or facts.',
  '引文不能证明这句话是所写的人说的，不能将他人的说法记成本人承认': 'The quote does not establish who said this.',
  '引文不能证明这是该人物的信念': 'The passage does not establish this belief.',
  '引文前有否定词': 'The excerpt omits a preceding negation.',
  '引文没有指出这是谁的认知或说法': 'The excerpt does not identify the knower or speaker.',
  '数量和所引原文对不上': 'The quantity differs from the quote.',
  '无法在所引原文中定位这条答案': 'Could not locate the answer in the quote.',
  '无法确认被替代的旧记录，保留原状态': 'Replacement could not be verified. Keeping the previous record.',
  '末尾的问话未见明确答复，不能单凭提问认定已获知': 'The last question has no clear reply. Asking does not establish knowledge.',
  '没有提供可用的新线索': 'No usable new lead.',
  '没有独立核对通过的证据': 'No independently verified evidence.',
  '结论与原句中的否定相反': 'The statement reverses the negation in the text.',
  '结论只在原文的疑问中出现，保留原句': 'Only a question mentions this. Keeping the original line.',
  '结论和所引原文的肯定、否定不一致': 'The statement reverses the meaning of the quote.',
  '结论太长，请拆开记录': 'Split the long conclusion into shorter records.',
  '缺少该人物知情或不知情的明确证据': 'No explicit evidence of what this person knew or did not know.',
  '计划或风险不能写成已经发生的事实': 'A plan or risk is not an actual event.',
  '说法、猜想、梦境和待确认的信息不能结案': 'A claim, guess, dream or unverified lead cannot resolve this thread.',
  '这条悬念没有这一问': 'No such question in this thread.',
  '重复原来的依据不能推翻旧答案': 'The original evidence cannot overturn its own answer.',
  '需要经核对的前因和本场结果，先后出现本身不能证明因果': 'Verify both the cause and this scene’s effect. Sequence alone does not establish causation.',
  '需要能直接证明两人关系的叙述原句': 'The relationship needs direct narrative evidence.',
  '作者在这一场删掉过这一条': 'The author removed this record from this scene.',
  '已有答案，需先给出推翻证据': 'Provide evidence overturning the existing answer first.',
  '没有可以推翻的答案': 'There is no answer to retract.',
  '悬念太长，请拆开记录': 'Split this long thread into shorter questions.',
}));

export function englishRejection(item: Rejected): Rejected {
  const kind = recordNames.get(item.kind) ?? item.kind;
  const text = item.kind === '证据核对' ? item.text.replace(/^第 (\d+) 场$/, 'Scene $1') : item.text;
  return { ...item, kind, text, reason: reasons.get(item.reason) ?? englishNotice(diagnosticText(item.reason, 'en')) };
}

// Translate tool-generated templates only, preserving interpolated paths,
// manuscript excerpts and the original details of errors from external tools.
function otherNotice(text: string): string {
  const rules: [RegExp, string][] = [
    [/^缺少作者指定的原句“(.+)”$/, 'Include the exact line “$1”.'],
    [/^作者要求不出现“(.+)”$/, 'Remove “$1” as requested.'],
    [/^最后一句须逐字写“(.+)”，.+$/, 'End with “$1” on its own line and stop.'],
    [/^直接写指定的末句，删去引出它的写作指令$/, 'Remove the writing instruction before the closing line.'],
    [/^电话应保持接通，正文写了“(.+)”$/, 'The call should stay connected. Review “$1”.'],
    [/^核对说话人“(.+)”是否应为同场的“(.+)”，.+$/, 'Check whether “$1” and “$2” refer to the same speaker.'],
    [/^在记下或复述 (\d+) 之前，.+$/, 'Show how the listener received $1 before writing it down or repeating it.'],
    [/^(.+)必须是 (\d+)（完整数字）$/, 'Use the complete number $2 for $1.'],
    [/^(.+)应瞒住“(.+)”，却说了“(.+)”$/, '$1 must keep “$2” secret. Revise “$3”.'],
    [/^给的依据在正文里找不到(?:唯一的原句)?：“([\s\S]+)”$/, 'Cannot locate a unique matching quote for “$1”.'],
    [/^已记录在 (H\d+)$/, 'Already recorded in $1.'],
    [/^和(.+)的名字太像，分不清是谁$/, 'Could be confused with $1.'],
    [/^(.+)也被这么叫，.*不当成同一个人$/, '$1 also uses this name. Keeping the characters separate.'],
    [/^作者写过这两人的关系（“(.+)”），以作者写的为准$/, 'Using the author’s relationship note “$1”.'],
    [/^缺少“(.+)”的叙述依据，改用原文$/, 'No narrative evidence for “$1”. Using the original passage.'],
    [/^场次操作需要场号和版本。$/, 'Specify a scene and revision.'],
    [/^没有收到(?:原稿|框架)：.*$/, 'Your draft or outline is empty.'],
    [/^(原稿|框架)有 (\d+) 字，超过 (\d+) 字。.*$/, 'Input has $2 characters. Split it into sections of at most $3 characters.'],
    [/^原稿只有 (\d+) 字，.*$/, 'Only $1 characters. Use Expand or provide at least 50 characters to polish.'],
    [/^第 (\d+) 场的这个版本已撤回.+$/, 'Scene $1 is no longer the current last scene. Reopen the scene list before retrying.'],
    [/^第 (\d+) 场是照你的原稿.+?（(drafts\/[^）]+)）.*$/, 'The original draft for scene $1 is missing ($2). Restore it before rewriting. This scene is unchanged.'],
    [/^第 (\d+) 场已保存，但.+（(.+)）$/, 'Scene $1 was saved. Could not write the log ($2).'],
    [/^第 (\d+) 场已经保存，但.+（(.+)）$/, 'Scene $1 was saved. Could not write the log ($2).'],
    [/^没有可导入的正文：.+$/, 'The manuscript contains no text to import.'],
    [/^scenes\/ 里有上次中断留下的文件：(.+)。.*$/, 'Check leftover manuscript files in scenes/ before continuing — $1.'],
    [/^第 (\d+) 场写了 (\d+) 版都不能用.*$/, 'None of the $2 drafts for scene $1 could be saved. Check the draft warnings and retry with a shorter scene or different direction.'],
    [/^未满足作者的明确要求，未存入正文。/, 'Scene not saved. Unmet author requirements — '],
    [/^问题有 (\d+) 字，超过 (\d+) 字.+$/, 'The question has $1 characters. Only the first $2 will be used.'],
    [/^当前重点已更新，有 (\d+) 字，超过 (\d+) 字.+$/, 'Focus saved ($1 characters). Planning uses up to $2 characters, dropping completed items first.'],
    [/^正在整理第 (\d+) 场的资料（至第 (\d+) 场）$/, 'Rebuilding scene $1 of $2'],
    [/^正文里出现了写作资料的说法：/, 'Planning notes in the manuscript — '],
    [/^照抄词条连续 (\d+) 字$/, 'Copied $1 characters from the glossary.'],
    [/^和词条冲突：(.+)写在了同一段$/, 'Glossary conflict in one paragraph — $1'],
    [/^一致性检查没有拿到合法的结果，这一版没检查（(.+)）$/, 'Continuity check skipped for this draft ($1).'],
    [/^这一版的部分正文没有完成一致性检查：/, 'Continuity review incomplete — '],
    [/^标说话人没有拿到合法的结果，这一版没查称呼（(.+)）$/, 'Could not verify speakers for this draft ($1).'],
    [/^对这一次.+?的要求有 (\d+) 字，超过 (\d+) 字.+$/, 'Instructions contain $1 characters. Only the first $2 are used.'],
    [/^本次方向有 (\d+) 字，超过 (\d+) 字.+$/, 'Direction contains $1 characters. Planning uses the first $2.'],
    [/^检查和前文有没有矛盾$/, 'Checking continuity'],
    [/^辅助检索没有拿到可用结果.*$/, 'The optional selector is unavailable. Using manuscript search.'],
    [/^词条里有 1 处没用上：.*$/, 'Review one glossary warning under Notes.'],
    [/^词条里有 (\d+) 处没用上：.*$/, 'Review $1 glossary warnings under Notes.'],
    [/^没有找到词条：.+$/, 'Start each entry with ## Name and add Triggers and Description.'],
    [/^第一条词条前面的文字没有用：.+$/, 'Text before the first ## Name heading was ignored.'],
    [/^有一条词条没有名称，没有用$/, 'A glossary entry without a name was skipped.'],
    [/^有两条“(.+)”，.+$/, 'Duplicate entry “$1”. Only the first is used.'],
    [/^“(.+)”没有写法，.+$/, 'Add a description to “$1” to use it.'],
    [/^“(.+)”的写法有 (\d+) 字，超过 (\d+) 字.+$/, '“$1” contains $2 characters. Using the first $3.'],
    [/^“(.+)”没有能用的触发词.+$/, 'Add a trigger of at least two characters to “$1”.'],
    [/^“(.+)”的触发词(.+)只有一个字.+$/, '“$1” has a one-character trigger ($2). Skipped.'],
    [/^“(.+)”的不能同段出现里，“(.+)”只有一个字.+$/, '“$1” ignores the one-character exclusion “$2”.'],
    [/^“(.+)”的不能同段出现里，“(.+)”就在触发词里.+$/, '“$1” ignores “$2” because it is also a trigger.'],
    [/^“(.+)”的不能同段出现里，“(.+)”在写法里.+$/, '“$1” ignores “$2” because it also occurs in the description.'],
  ];
  for (const [pattern, replacement] of rules) if (pattern.test(text)) return text.replace(pattern, replacement);
  return text;
}
