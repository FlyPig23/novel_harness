#!/usr/bin/env python3
"""规划目标和前面几场的规划目标/摘要有多像：找“把上一场再做一遍”的候选。只读。"""
import json, sys, importlib.util
spec = importlib.util.spec_from_file_location('hooks', __file__.replace('repeat.py', 'hooks.py'))
hk = importlib.util.module_from_spec(spec); spec.loader.exec_module(hk)
R = hk.ROOT + '/'
d = json.load(open(sys.argv[1]))
B = {x['book']: x for x in d}
SEG = [('eval/runs/memory-long/base', 2, 22), ('eval/runs/pullback/book', 23, 30), ('eval/runs/pullback-focus/book', 31, 36),
       ('eval/runs/pullback-focus-v2/book', 31, 36), ('eval/runs/pullback-focus-v3/book', 34, 36), ('eval/runs/leak-check/book', 34, 36),
       ('eval/runs/linwan-r12-genre/harness', 2, 13), ('eval/runs/linwan-r8-n800/harness', 2, 9), ('eval/runs/linwan-r8-n800-v2/harness', 2, 9)]
TH = float(sys.argv[2]) if len(sys.argv) > 2 else 0.25
allv = []
for b, lo, hi in SEG:
    rows = {r['scene']: r for r in B[b]['rows']}
    st = json.load(open(R + b + '/state.json'))
    S = {s['index']: s['summary'] for s in st['scenes']}
    for i in range(lo, hi + 1):
        g = hk.bigrams(rows[i]['planGoal'])
        for k in (1, 2, 3):
            j = i - k
            if j not in rows or 'planGoal' not in rows[j]:
                continue
            sg = hk.jacc(g, hk.bigrams(rows[j]['planGoal']))
            ss = hk.jacc(g, hk.bigrams(S[j]))
            allv.append(sg)
            if sg >= TH or ss >= TH:
                print(f"{b} s{i} vs s{j}: goalJ={sg:.2f} goal-vs-summaryJ={ss:.2f}\n   s{i} goal: {rows[i]['planGoal'][:60]}\n   s{j} goal: {rows[j]['planGoal'][:60]}")
allv.sort()
print('n pairs', len(allv), 'median goalJ', allv[len(allv)//2], 'p90', allv[int(len(allv)*0.9)])
