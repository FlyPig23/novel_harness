Update the memory of an English novel from the manuscript below. Write every free-text field in English. Preserve the original spelling of names. Evidence must be copied verbatim from this scene.

## Cast
{{characters}}

## Relationships
{{relations}}

## Open questions
{{hooks}}

## Answered questions
{{closedHooks}}

## Previous facts and perspectives
{{previousFacts}}

## Place and object aliases
{{entities}}

## Existing causal links
{{priorChanges}}

## Manuscript
{{scene}}

Return JSON. Read through the last sentence before deciding what is true. For every evidence field, copy one continuous exact substring, including the subject, verb, objects, negations and relevant numbers. When a pronoun needs an antecedent, include the preceding sentence identifying that person. Do not add quote marks, ellipses or paraphrases. If a pronoun needs context include the preceding sentence. Use empty arrays or strings for absent data.

- summary: one or two short sentences on what changed. Attribute claims, dreams and beliefs. Keep actions with the right person. A request does not imply the person saw or received the item.
- characters: people present or mentioned by name. Use the canonical name and only explicit aliases, never pronouns, generic roles or collective labels. Keep different people with the same description separate. For status and traits quote concise supported descriptions, otherwise "".
- newHooks: new unresolved questions with text and evidence. Only record a real unresolved question raised by the scene. Do not invent a mystery for every action or duplicate existing questions. Use one question per event. When the origin of a sound is unknown, ask about its source. Do not attribute it to a nearby character. Never assume an action happened just to pose a question. Quote the passage first. Phrase the question using only details in that quote. Do not add a time, place or number from elsewhere. Consider how someone got information they were not expected to have. Leave resolvedHooks empty.
- hookUpdates: use the existing id, a 1-based part number, kind (progress, answer or retract), text (the shortest verbatim answer or key phrase) and evidence containing it. "Who sent the letter and why?" has two parts. Identifying the sender does not answer the motive. Mere mentions are not progress. A guess, rumor, dream or unverified confession is not an answer. Retract an answer contradicted by new evidence.
- facts: up to five records. text is a short explicit statement close to the original. Use world for a narrated fact, claim for what was said, belief for assumptions, dream for a dream, uncertain for doubt, knows for knowledge explicitly acquired or held, unaware for explicit ignorance. Use world and holder "" for objective actions and locations ("Ben hid a key."). Reserve knows and unaware for explicit knowledge ("Mara learned the code.") or ignorance ("Mara did not know the code."). A person being present does not prove they heard. holder is the name of the person whose knowledge or perspective is described, otherwise "". For a change of the same property of the same person or object, replaces is the exact earlier F identifier, otherwise "". Prefer the new state over repeated details.
- relations: a, b, relation (what a is to b, a short noun such as sister or landlord) and evidence. Require explicit narration naming both people. Never infer kinship from a form of address. Skip unchanged pairs.
- changes: up to two explicit causes and their actual effects. Copy cause and effect as separate, nonoverlapping, verbatim passages, retaining connective words such as because or therefore. For an explicit link to a previous effect or world fact use its C or F identifier as cause. Plans, purposes, perceptions and mere chronological order are not consequences. If there is no explicit link, return [].
- entityLinks: only explicit place or object aliases. Give type (place or object), name, alias and exact evidence with both names and the naming phrase.
