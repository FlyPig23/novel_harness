Audit proposed memory records against the complete English scene. Evaluate each key independently. Read corrections at the end before accepting any claim.

## Candidates
{{candidates}}

## New N and existing H questions
{{dedupe}}

## Manuscript
{{scene}}

Return JSON with checks and duplicates. Write in English. For each key give verdict confirmed, partial, uncertain or false, missing (empty only if confirmed), evidence (one continuous exact passage with punctuation, including the named subject) and answer (shortest exact supporting words from that passage). Do not add ellipses. If unsupported, leave both strings empty.
F: verify subject, action, number, time and negation. A quoted claim, belief or dream can support only that perspective. For knows or unaware require evidence about that specific person. Confirm replacement only if the same state changed.
H: answer only the named part. A confirmed identity is not a motive or destination. Excluding one suspect is partial. Progress needs actual new information. A retraction needs an explicit contradiction or correction.
C: independently find the cause of the actual consequence. A purpose, plan or prior event alone is insufficient. An explicit consequence or direct response to an action qualifies. A person's reaction does not establish the truth of what was said. For answer copy the cause, not the effect. In evidence include both in one contiguous quotation. If an earlier cause was cited, copy it into answer and quote the current effect with its link to that cause as evidence.
duplicates: only equivalent questions asking the same thing of the same subject, each with proposal (N id) and existing (H id). Reopening an answer is not a new question. Otherwise return [].
