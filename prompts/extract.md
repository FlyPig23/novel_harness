下面是小说的一段正文，以及读到这段之前已知的人物和悬念。请提取这段正文带来的变化，供之后写作时参考。

【已知人物】
{{characters}}

【还没解决的悬念】
{{hooks}}

【这段正文】
{{scene}}

要求：
1. summary：用不超过 120 字概括这段发生了什么。
2. characters：这段里出场的人物。name 必须和正文里的写法完全一致；status 写这段之后他的处境，不超过 40 字；traits 只给第一次出现的人物填写（身份、性格，不超过 40 字），已知人物填空字符串。
3. newHooks：这段新埋下、还没有答案的悬念。text 用一句话说明悬念，不超过 40 字；evidence 从正文里原样摘一句作为依据，不超过 30 字，不要改字。没有就留空数组。
4. resolvedHooks：这段已经给出答案的悬念编号，只能从上面的编号里选；没有就留空数组。
5. facts：这段确立的、之后必须保持一致的事实（时间、地点、物品、关系等），最多 5 条。text 不超过 40 字；evidence 从正文里原样摘一句作为依据，不超过 30 字，不要改字。
6. 只写正文里明确出现的内容，不要推测。日期和数字必须和正文完全一致。

按 JSON 输出，字段：summary、characters（每项有 name、status、traits）、newHooks（每项有 text、evidence）、resolvedHooks、facts（每项有 text、evidence）。
