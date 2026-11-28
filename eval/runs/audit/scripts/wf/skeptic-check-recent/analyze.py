import json, glob, os, re
root='/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/eval/runs'
books=[os.path.dirname(p) for p in glob.glob(root+'/*/*/state.json')]
tot=dict(checks=0, counted=0, by_sec={}, recent_src=0, recent_summary_char=0)
examples=[]
for b in sorted(books):
    st=json.load(open(b+'/state.json'))
    chars={s['index']:s['chars'] for s in st['scenes']}
    for rd in sorted(glob.glob(b+'/runs/*-scene-*')):
        n=int(rd[-4:])
        prev=[i for i in sorted(chars) if i<n]
        total=0; start=prev[0] if prev else 1
        for i in reversed(prev):
            total+=chars[i]
            if total>=2400: start=i; break
        else:
            start=prev[0] if prev else 1
        recent=set(i for i in prev if i>=start)
        try:
            calls=json.load(open(rd+'/calls.json')); chk=json.load(open(rd+'/check.json'))
        except Exception: continue
        cp={c['step']:c['prompt'] for c in calls if c['step'].startswith('check')}
        for a in chk:
            p=cp.get(f"check-{a['attempt']}")
            if not p: continue
            tot['checks']+=1
            secs=re.split(r'【([^】]+)】', p)
            sec={secs[i]:secs[i+1] for i in range(1,len(secs)-1,2)}
            for iss in a['counted']:
                if iss.get('type')=='称呼': continue
                tot['counted']+=1
                f=iss['fact']
                where=[k for k,v in sec.items() if k!='新写的一场' and f[:12] in v]
                w=where[0] if where else '?'
                tot['by_sec'][w]=tot['by_sec'].get(w,0)+1
                # which scene does the fact derive from?
                src=None
                if w=='前情摘要':
                    m=[l for l in sec[w].split('\n') if f[:12] in l]
                    if m:
                        mm=re.match(r'第 (\d+) 场', m[0]); src=int(mm.group(1)) if mm else None
                elif w=='已经确立的事实':
                    for fa in st['facts']:
                        if f[:12] in fa['text']: src=fa['scene']; break
                elif w=='人物':
                    for c in st['characters']:
                        if f[:12] in (c.get('status') or '') : src=('status',c.get('lastScene'))
                elif w in ('开头片段',):
                    src=1
                elif w=='较早场次里相关的原文':
                    m=[l for l in sec[w].split('\n') if f[:12] in l]
                    mm=re.match(r'第 (\d+) 场', m[0]) if m else None; src=int(mm.group(1)) if mm else None
                s_idx=src[1] if isinstance(src,tuple) else src
                if isinstance(s_idx,int) and s_idx in recent:
                    tot['recent_src']+=1
                    if w in ('前情摘要','已经确立的事实','人物'): tot['recent_summary_char']+=1
                    if len(examples)<12: examples.append((os.path.relpath(b,root), n, w, src, f[:30], iss['evidence'][:25]))
print(len(books),'books', tot)
for e in examples: print(e)
