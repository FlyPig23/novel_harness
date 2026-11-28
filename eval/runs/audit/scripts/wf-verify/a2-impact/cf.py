import json, os, sys, itertools
root = sys.argv[1]
runs = []
for dp, dn, fn in os.walk(root):
    if 'xiaoyi' in dp: continue
    if 'report.json' in fn:
        r = json.load(open(os.path.join(dp, 'report.json')))
        if r.get('attempts') and 'chosenAttempt' in r: runs.append((dp, r))
def score(a):
    code = [p for p in a['problems'] if not (p.startswith('和前文矛盾') or p.startswith('称呼不对'))]
    s = (1 if code else 0) + a['selfRepeat'] + a['overlapPrev']
    s += 0.5 if any('截断' in p for p in code) else 0
    s += 2 if any('写作资料' in p for p in code) else 0
    s += 0.5 * len(a.get('issues', []))
    return s
import collections
full = [r for _, r in runs if len(r['attempts']) == 3 and all(a['problems'] for a in r['attempts'])]
print('runs', len(runs), 'all-3-failed', len(full))
for thr in (1.94, 2.0, 2.37):
    # counterfactual: copy replaces each attempt position; wins if both others score > thr (or >= for later position ties)
    wins = 0; tot = 0
    for r in full:
        for i in range(3):
            others = [score(a) for j, a in enumerate(r['attempts']) if j != i]
            tot += 1
            if all(o > thr for o in others): wins += 1
    print(f'copy score {thr}: copy would win in {wins}/{tot} position-substitutions among all-failed runs')
# any run where two attempts both >= 2.0
c = 0
for dp, r in runs:
    ss = sorted(score(a) for a in r['attempts'])
    if len(ss) >= 2 and ss[1] >= 2.0: c += 1; print('  two>=2.0:', dp.replace(root,''), [round(score(a),2) for a in r['attempts']])
print('runs with >=2 attempts scoring >=2.0:', c)
sr = sorted((a['selfRepeat'] for _, r in runs for a in r['attempts']), reverse=True)[:5]
print('top selfRepeat', [round(x,3) for x in sr])
print('min chars', min(a['chars'] for _, r in runs for a in r['attempts']))
