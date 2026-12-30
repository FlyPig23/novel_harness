Review this scene against the book's genre rules.

## Genre rules
{{genre}}

## Manuscript
{{scene}}

Flag only events the narration presents as real or leaves genuinely ambiguous. Ignore metaphors, dreams, speculation, mistaken impressions and characters' unsupported claims unless the narrator establishes the event independently. Respect abilities and exceptions the rules allow.

Use "violation" for an established event the rules forbid. For example, in a realistic novel, water flows uphill against gravity without a physical cause. Use "uncertain" when the scene leaves room for an ordinary explanation or the reader cannot yet tell whether the event happened.

Return a JSON object with an items array. Each item has kind ("violation" or "uncertain"), evidence (one continuous exact quotation from the scene, including the subject and any negation, up to 160 characters), and reason (one English sentence naming the relevant rule, up to 150 characters). If nothing qualifies, return {"items":[]}.
