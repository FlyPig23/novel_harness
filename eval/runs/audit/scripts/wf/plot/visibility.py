#!/usr/bin/env python3
"""规划要推进的悬念，提取时看不看得到；当前重点里的悬念，规划时看不看得到。只读。"""
import json, sys, re
R = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/'
d = json.load(open(sys.argv[1]))
B = {x['book']: x for x in d}
tot_planned = tot_unseen = 0
for x in d:
    b = x['book']
    pl = un = 0
    ex = []
    for r in x['rows']:
        if r.get('extractShown') is None or 'advance' not in r:
            continue
        for h in r['advance']:
            pl += 1
            if h not in r['extractShown']:
                un += 1
                ex.append((r['scene'], h, h in r['resolvedIds']))
    if pl:
        print(f"{b:45s} planned {pl:3d} not shown to extract {un:3d} {ex[:8]}")
    tot_planned += pl; tot_unseen += un
print('total (books overlap: copied scenes counted again)', tot_planned, tot_unseen)

# 当前重点里的三条悬念，规划和提取时是不是在【还没解决的悬念】里
for b in ('eval/runs/pullback-focus/book', 'eval/runs/pullback-focus-v2/book', 'eval/runs/pullback-focus-v3/book', 'eval/runs/leak-check/book'):
    st = json.load(open(R + b + '/state.json'))
    focus = open(R + b + '/focus.md', encoding='utf8').read()
    fids = [h['id'] for h in st['hooks'] if h['text'].strip() and h['text'].strip() in focus]
    print('==', b, 'focus hooks', fids)
    for r in B[b]['rows']:
        if r['scene'] < 31 or not r.get('run'):
            continue
        c = json.load(open(f"{R}{b}/runs/{r['run']}/context.json"))
        ph = {p['key']: p['why'] for s in c['plan'] if s['name'] == 'hooks' for p in s.get('picks', [])}
        calls = json.load(open(f"{R}{b}/runs/{r['run']}/calls.json"))
        plan_prompt = next((cl['prompt'] for cl in calls if cl.get('step') == 'plan'), '')
        done_marks = plan_prompt.count('已经做到了')
        print(f"  s{r['scene']} plan sees: {[(f, ph.get(f, '-')) for f in fids]} 'done' marks in plan prompt: {done_marks} advance {r['advance']} resolved {r['resolvedIds']}")
