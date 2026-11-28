#!/usr/bin/env python3
"""未解决的悬念，规划最后一次看到它是哪一场；多少条很久没进过规划的提示词（等于被放下了）。只读。"""
import json, sys
from collections import Counter
R = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/'
d = json.load(open(sys.argv[1]))
B = {x['book']: x for x in d}
for b in ('eval/runs/pullback-focus-v2/book', 'eval/runs/pullback/book', 'eval/runs/memory-long/base', 'eval/runs/linwan-r12-genre/harness', 'eval/runs/relations/with', 'eval/runs/address/with-check'):
    st = json.load(open(R + b + '/state.json'))
    rows = [r for r in B[b]['rows'] if r.get('planShown') is not None]
    last = st['scenes'][-1]['index']
    seen = {}
    advanced = Counter()
    why = Counter()
    for r in rows:
        c = json.load(open(f"{R}{b}/runs/{r['run']}/context.json"))
        for s in c['plan']:
            if s['name'] == 'hooks':
                for p in s.get('picks', []):
                    seen.setdefault(p['key'], []).append(r['scene'])
                    why[p['why']] += 1
        for h in r['advance']:
            advanced[h] += 1
    opn = [h for h in st['hooks'] if h['status'] == 'open']
    # 只看规划有 picks 记录以后开出来的，或者开着跨过了记录期的
    first_rec = rows[0]['scene']
    buckets = Counter()
    never_adv = 0
    for h in opn:
        sc = [s for s in seen.get(h['id'], []) if s > h['opened']]
        ls = max(sc) if sc else None
        gap = last + 1 - (ls if ls else max(h['opened'], first_rec - 1) + 1)
        buckets['shown in last 5 plans' if ls and last - ls < 5 else 'not shown in last 5 plans'] += 1
        if advanced[h['id']] == 0:
            never_adv += 1
    print(f"== {b} last scene {last}, open {len(opn)}; plan 'why' counts {dict(why)}; scenes with picks {len(rows)}")
    print('   ', dict(buckets), f'never in any plan advanceHooks: {never_adv}/{len(opn)}')
