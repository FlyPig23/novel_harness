#!/usr/bin/env python3
"""未解决悬念里，说的是同一样东西的有多少（按关键词和两字片段相似度粗算）。只读。"""
import json, sys, importlib.util, re
spec = importlib.util.spec_from_file_location('hooks', __file__.replace('dupes.py', 'hooks.py'))
hk = importlib.util.module_from_spec(spec); spec.loader.exec_module(hk)
R = hk.ROOT + '/'
for b, words in [('eval/runs/pullback-focus-v2/book', ['纽扣|蓝扣', '录音机', '林晓', '钥匙', '门', '球体|黄铜球', '灰绿|触须', '17']),
                 ('eval/runs/address/with-check', ['遗嘱|信', '茶庄', '陆衡', '账']),
                 ('eval/runs/linwan-r12-genre/harness', ['收据', '钥匙', '男子|男人', '苔藓'])]:
    st = json.load(open(R + b + '/state.json'))
    opn = [h for h in st['hooks'] if h['status'] == 'open']
    print('==', b, 'open', len(opn))
    for w in words:
        xs = [h for h in opn if re.search(w, h['text'])]
        print(f"   [{w}] {len(xs)}: " + ' | '.join(f"{h['id']}@s{h['opened']}" for h in xs))
    pairs = []
    for i in range(len(opn)):
        for j in range(i + 1, len(opn)):
            s = hk.jacc(hk.bigrams(opn[i]['text']), hk.bigrams(opn[j]['text']))
            if s >= 0.3:
                pairs.append((round(s, 2), opn[i]['id'], opn[j]['id']))
    print('   pairs with bigram Jaccard>=0.3:', sorted(pairs, reverse=True)[:10])
