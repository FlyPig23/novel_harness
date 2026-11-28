import json, os, sys, re, collections
root = sys.argv[1]
reps = []
for dp, dn, fn in os.walk(root):
    if 'xiaoyi' in dp: continue
    if 'report.json' in fn:
        try: reps.append((dp, json.load(open(os.path.join(dp, 'report.json')))))
        except Exception as e: pass
print('reports', len(reps))
n_att = 0; prob = collections.Counter(); allfail = []; chosen_failed = []; rechecked = []; issue_counts = collections.Counter()
lowchars = []; bigcopy = []; leakruns = []; loops = []
for dp, r in reps:
    atts = r.get('attempts', [])
    if not atts or 'chosenAttempt' not in r: continue
    for a in atts:
        n_att += 1
        for p in a.get('problems', []):
            key = re.sub(r'[\d.]+%?', 'N', p)[:30]
            prob[key] += 1
        if 'issues' in a: issue_counts[len(a['issues'])] += 1
        if a.get('chars', 9999) < 600: lowchars.append((dp, a['attempt'], a['chars']))
        if a.get('overlapPrev', 0) > 0.5: bigcopy.append((dp, a['attempt'], round(a['overlapPrev'], 2)))
        if a.get('selfRepeat', 0) > 0.3: loops.append((dp, a['attempt'], round(a['selfRepeat'], 2)))
        if any('写作资料' in p for p in a.get('problems', [])): leakruns.append((dp, a['attempt']))
    ch = [a for a in atts if a['attempt'] == r['chosenAttempt']][0]
    codefail = [p for p in ch.get('problems', []) if not (p.startswith('和前文矛盾') or p.startswith('称呼不对'))]
    if all(a.get('problems') for a in atts): allfail.append(dp)
    if codefail: chosen_failed.append((dp, r['chosenAttempt'], codefail))
    if ch.get('checkedBeforeSave'): rechecked.append(dp)
print('attempts', n_att)
for k, v in prob.most_common(25): print(v, k)
print('issue count dist', sorted(issue_counts.items()))
print('runs all attempts failed', len(allfail))
print('chosen draft failed code check', len(chosen_failed))
for x in chosen_failed[:40]: print('  ', x[0].replace(root, ''), x[1], x[2])
print('rechecked', len(rechecked))
print('lowchars(<600)', len(lowchars)); [print('  ', x[0].replace(root,''), x[1], x[2]) for x in lowchars[:20]]
print('bigcopy(>50%)', len(bigcopy)); [print('  ', x[0].replace(root,''), x[1], x[2]) for x in bigcopy[:20]]
print('loops(selfRepeat>0.3)', len(loops)); [print('  ', x[0].replace(root,''), x[1], x[2]) for x in loops[:20]]
print('leak attempts', len(leakruns))
