#!/usr/bin/env python3
"""隔了 5 场以上才解决的悬念：是哪条、规划和提取时它是怎么被挑进来的、规划有没有点名推进它。只读。"""
import json, sys
R = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/'
d = json.load(open(sys.argv[1]))
B = {x['book']: x for x in d}
SEG = [('eval/runs/linwan-r8-n800/harness', 2, 9), ('eval/runs/linwan-r8-n800-v2/harness', 2, 9),
       ('eval/runs/memory-long/base', 2, 22), ('eval/runs/pullback/book', 23, 30),
       ('eval/runs/pullback-focus/book', 31, 36), ('eval/runs/pullback-focus-v2/book', 31, 36),
       ('eval/runs/pullback-focus-v3/book', 34, 36), ('eval/runs/leak-check/book', 34, 36),
       ('eval/runs/linwan-r12-genre/harness', 2, 13)] + [(f'eval/runs/{x}', 4, 15) for x in (
       'relations/without', 'relations/with', 'relations/authored', 'relations/with-v1', 'address/with-check', 'address/authored-check',
       'address-ext/with-check', 'address-ext/authored-check', 'address-rerun/with-check', 'address-rerun/authored-check')]
n = 0
for b, lo, hi in SEG:
    st = json.load(open(R + b + '/state.json'))
    H = {h['id']: h for h in st['hooks']}
    focus = open(R + b + '/focus.md', encoding='utf8').read() if True else ''
    for r in B[b]['rows']:
        if not (lo <= r['scene'] <= hi) or not r.get('run'):
            continue
        c = json.load(open(f"{R}{b}/runs/{r['run']}/context.json"))
        pw = {p['key']: p['why'] for s in c.get('plan', []) if s['name'] == 'hooks' for p in s.get('picks', [])}
        ew = {p['key']: p['why'] for s in c.get('extract', []) if s['name'] == 'hooks' for p in s.get('picks', [])}
        for hid, age in zip(r['resolvedIds'], r['resolvedAges']):
            if age >= 5:
                n += 1
                inf = H[hid]['text'].strip() in focus
                print(f"{b} s{r['scene']} {hid} age {age} planWhy={pw.get(hid,'-')} extractWhy={ew.get(hid,'-')} planned={hid in r['advance']} inFocus={inf} : {H[hid]['text'][:30]}")
print('total', n)
