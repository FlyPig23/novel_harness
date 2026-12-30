Check open questions and established facts against the book's genre rules.

## Genre rules
{{genre}}

## Open questions and facts
{{threads}}

Flag a fact when it records a forbidden event as real. Flag an open question when its premise needs an explanation under the rules, even if the event comes from someone's testimony. In a realistic novel, a question about a ghost visiting at midnight calls for a plausible explanation. An unexplained knock at the door fits the genre.

Skip unusual events the rules permit and events already explained within those rules. Return a JSON object with an items array. Each item has id (copy the exact ID, such as H12 or F3) and reason (one English sentence, up to 150 characters). If nothing qualifies, return {"items":[]}.
