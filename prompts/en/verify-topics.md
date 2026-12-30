Audit only the listed questions in the dialogue.

## Speaker guidance
{{speakers}}

## Author direction
{{direction}}

## Manuscript
{{scene}}

## Scope
{{questionLimit}}

For each question, imagine the listener knows only the event, period or document permitted above. Could they answer using that information alone? A related person, a later procedure or a second document can require information outside the limit. Resolve pronouns from context.

Return a JSON object with reviews. Include each id once, the actual speaker, needed (minimum information and time required) and verdict. Use "sufficient" if the allowed information suffices, "outside" if more is needed and "uncertain" if ambiguous. If permitted by the speaker guidance, use "exempt" for an unrestricted speaker or a line required verbatim. Write in English.

## Questions
{{questionList}}
