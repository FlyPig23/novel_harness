#!/usr/bin/env python3
"""补充度量：规划推进的悬念有多“新”、每场新开悬念的分布、最早的三条悬念、同一动作反复出现的场次。读 out.json 和书本身。"""
import json, re, sys
from collections import Counter
R = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/'
d = json.load(open(sys.argv[1]))
B = {x['book']: x for x in d}
# 独立的生成段（不重复计算复制来的场次）
SEGMENTS = [
    ('eval/runs/linwan-r8-n800/harness', 2, 9), ('eval/runs/linwan-r8-n800-v2/harness', 2, 9),
    ('eval/runs/memory-long/base', 2, 22), ('eval/runs/pullback/book', 23, 30),
    ('eval/runs/pullback-focus/book', 31, 36), ('eval/runs/pullback-focus-v2/book', 31, 36),
    ('eval/runs/pullback-focus-v3/book', 34, 36), ('eval/runs/leak-check/book', 34, 36),
    ('eval/runs/linwan-r12-genre/harness', 2, 13),
    ('eval/runs/relations/without', 4, 15), ('eval/runs/relations/with', 4, 15), ('eval/runs/relations/authored', 4, 15),
    ('eval/runs/relations/with-v1', 4, 10), ('eval/runs/address/with-check', 4, 15), ('eval/runs/address/authored-check', 4, 15),
    ('eval/runs/address-ext/with-check', 4, 15), ('eval/runs/address-ext/authored-check', 4, 15),
    ('eval/runs/address-rerun/with-check', 4, 15), ('eval/runs/address-rerun/authored-check', 4, 15),
]
def group(b):
    return 'shen' if any(k in b for k in ('relations', 'address')) else 'linwan'
tot = {'linwan': Counter(), 'shen': Counter()}
ages_all = {'linwan': Counter(), 'shen': Counter()}
opened_dist = {'linwan': Counter(), 'shen': Counter()}
for b, lo, hi in SEGMENTS:
    st = json.load(open(R + b + '/state.json'))
    H = {h['id']: h for h in st['hooks']}
    rows = [r for r in B[b]['rows'] if lo <= r['scene'] <= hi]
    ages = Counter()
    for r in rows:
        opened_dist[group(b)][min(r['opened'], 4)] += 1
        for hid in r.get('advance', []):
            a = r['scene'] - H[hid]['opened']
            ages['1' if a <= 1 else '2-4' if a <= 4 else '5-9' if a <= 9 else '>=10'] += 1
    g = group(b)
    ages_all[g].update(ages)
    print(f"{b:42s} {lo:2d}-{hi:2d} advanceHooks age dist {dict(ages)}  opened/scene dist {dict(Counter(min(r['opened'],4) for r in rows))}")
for g in ('linwan', 'shen'):
    n = sum(ages_all[g].values())
    print(g, 'advance age', {k: f'{v} ({v/n:.0%})' for k, v in sorted(ages_all[g].items())}, 'opened dist (4=4+)', dict(sorted(opened_dist[g].items())))

# 最早的三条悬念（规划每场固定附上）
for b in ('eval/runs/pullback-focus-v2/book', 'eval/runs/linwan-r12-genre/harness', 'eval/runs/relations/with'):
    st = json.load(open(R + b + '/state.json'))
    H = {h['id']: h for h in st['hooks']}
    pinned = Counter()
    for r in B[b]['rows']:
        if r.get('planShownWhy') is None: continue
    # 从 context.json 重新读 oldest 的 key
    import glob, os
    for r in B[b]['rows']:
        if not r.get('run'): continue
        c = json.load(open(f"{R}{b}/runs/{r['run']}/context.json"))
        for s in c['plan']:
            if s['name'] == 'hooks':
                for p in s.get('picks', []):
                    if p['why'] == 'oldest': pinned[p['key']] += 1
    print('==', b)
    for k, v in pinned.most_common():
        h = H[k]
        print(f"  {k} pinned {v}x opened s{h['opened']} status {h['status']} resolved {h.get('resolved')} : {h['text'][:40]}")

# 独立生成段的汇总表
print('\n== 独立生成段汇总')
print('book | scenes | opened | resolved | open start->end | scenes resolved=0 | planned ids | planned resolved same scene | plan empty | max resolved age')
for b, lo, hi in SEGMENTS:
    rows = [r for r in B[b]['rows'] if lo <= r['scene'] <= hi]
    ages = [a for r in rows for a in r['resolvedAges']]
    print(f"{b} | {len(rows)} | {sum(r['opened'] for r in rows)} | {sum(r['resolved'] for r in rows)} | {rows[0]['openBefore']}->{rows[-1]['openAfter']} | "
          f"{sum(1 for r in rows if r['resolved']==0)} | {sum(len(r.get('advance',[])) for r in rows)} | {sum(len(r.get('advanceResolvedSame',[])) for r in rows)} | "
          f"{sum(1 for r in rows if not r.get('advance'))} | {max(ages) if ages else '-'}")
for g in ('linwan', 'shen'):
    segs = [(b, lo, hi) for b, lo, hi in SEGMENTS if group(b) == g]
    rows = [r for b, lo, hi in segs for r in B[b]['rows'] if lo <= r['scene'] <= hi]
    print(g, 'scenes', len(rows), 'opened', sum(r['opened'] for r in rows), 'resolved', sum(r['resolved'] for r in rows),
          'resolved0', sum(1 for r in rows if r['resolved'] == 0), 'planEmpty', sum(1 for r in rows if not r.get('advance')),
          'planned', sum(len(r.get('advance', [])) for r in rows), 'plannedHit', sum(len(r.get('advanceResolvedSame', [])) for r in rows),
          'resolvedNotPlanned', sum(len([h for h in r['resolvedIds'] if h not in r.get('advance', [])]) for r in rows))

# 同一个动作反复出现：摘要里的关键词
print('\n== 摘要关键词出现的场次')
def kw(b, lo, hi, words):
    st = json.load(open(R + b + '/state.json'))
    out = {}
    for w in words:
        out[w] = [s['index'] for s in st['scenes'] if lo <= s['index'] <= hi and re.search(w, s['summary'])]
    return out
for b, lo, hi, words in [
    ('eval/runs/pullback-focus-v2/book', 2, 36, ['门(外|把手|锁|缝|被|开)|撞开|推开', '录音机', '周叙.*(昏迷|死亡|濒死|力竭)', '时间倒流|十秒', '触须']),
    ('eval/runs/linwan-r12-genre/harness', 2, 13, ['黑暗', '走廊|楼道|楼梯', '男子|男声']),
]:
    for w, xs in kw(b, lo, hi, words).items():
        print(f"  {b} [{w}] {len(xs)} scenes: {xs}")
