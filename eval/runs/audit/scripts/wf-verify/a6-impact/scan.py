import json, os, re, sys
root = sys.argv[1]
tot=0; withres=0; resids=0; notshown=0; above=0; examples=[]
for dp, dn, fn in os.walk(root):
    if 'xiaoyi' in dp.lower(): continue
    if 'extract.json' not in fn: continue
    tot+=1
    ex=json.load(open(os.path.join(dp,'extract.json')))
    calls=json.load(open(os.path.join(dp,'calls.json'))) if 'calls.json' in fn else []
    ps=[c['prompt'] for c in calls if c.get('step')=='extract']
    shown=set()
    if ps:
        p=ps[-1]
        m=re.search(r'【还没解决的悬念】(.*?)【这段正文】', p, re.S)
        if m: shown=set(re.findall(r'H\d+', m.group(1)))
    r=ex.get('resolvedHooks',[])
    if r: withres+=1
    mx=max([int(s[1:]) for s in shown], default=0)
    for x in r:
        resids+=1
        x=x.strip()
        if x not in shown:
            notshown+=1
            mm=re.fullmatch(r'H(\d+)',x)
            if mm and int(mm.group(1))>mx:
                above+=1; examples.append((dp, x, mx, len(ex.get('newHooks',[]))))
print('extracts',tot,'with resolved',withres,'resolved ids',resids,'not in shown',notshown,'above max shown',above)
for e in examples[:20]: print(e)
