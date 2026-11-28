#!/usr/bin/env python3
"""
情节推动的度量：只读 eval/runs 下生成的书，不改任何项目文件，不调用模型。
用法：python3 -I hooks.py [--json out.json] [--scenes]
每本书：
  - 每场新开/解决的悬念（以最终 state.json 里 hooks 的 opened/resolved 为准），
    以及提取原始输出（runs/*/extract.json）里的条数和被代码拒掉的条数（report.json 的 rejected）
  - 未解决悬念数怎么增长
  - 规划的 advanceHooks（plan-raw.json 原始 / report.json 清洗后）为空的比例，计划推进的是否当场被标解决
  - 解决的悬念隔了几场，老悬念有没有被解决
  - 规划/提取实际看到了多少条未解决悬念（context.json 里 hooks 段的 picks）
  - 场与场之间的相似度（摘要、规划 vs 上一场正文），找可能原地打转的场次
"""
import glob, json, os, re, sys, hashlib
from collections import Counter, defaultdict

ROOT = '/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness'
FUNC = set('的了着是一个在不有这那她他我你们也就都和把被吗呢吧啊很还又')
SPLIT = re.compile(r'[\s　-〿＀-￯ -⁯!-/:-@\[-`{-~“”‘’…—·《》「」『』【】]+')


def bigrams(s):
    out = set()
    for seg in SPLIT.split(s or ''):
        for i in range(len(seg) - 1):
            a, b = seg[i], seg[i + 1]
            if a in FUNC or b in FUNC:
                continue
            out.add(a + b)
    return out


def jacc(a, b):
    return len(a & b) / len(a | b) if a and b else 0.0


def contain(a, b):
    """a 的片段有多少出现在 b 里"""
    return len(a & b) / len(a) if a else 0.0


def load(p):
    with open(p, encoding='utf8') as f:
        return json.load(f)


def books():
    out = []
    for p in sorted(glob.glob(f'{ROOT}/eval/runs/**/state.json', recursive=True)):
        if '/probes/' in p:
            continue  # 记忆探针：每本只多写一场，和 base 重复
        out.append(os.path.dirname(p))
    return out


def scene_hashes(b):
    return [hashlib.md5(open(f, 'rb').read()).hexdigest() for f in sorted(glob.glob(b + '/scenes/*.txt'))]


def own_start(b, all_books, H):
    """这本书自己写的第一场：和其他书共同前缀之后的第一场（共同前缀里的场次是复制来的）"""
    def first_run(book, idx):
        c = sorted(glob.glob(f'{book}/runs/*-scene-{idx:04d}'))
        return os.path.basename(c[0])[:15] if c else '99999999T999999'
    best = 0
    for o in all_books:
        if o == b:
            continue
        k = 0
        while k < min(len(H[b]), len(H[o])) and H[b][k] == H[o][k]:
            k += 1
        if k == 0:
            continue
        if k == len(H[o]) and len(H[b]) > k:
            best = max(best, k)          # o 整本是 b 的前缀：o 是父本
        elif k == len(H[b]):
            continue                     # b 是 o 的前缀：b 是父本
        elif first_run(o, k + 1) < first_run(b, k + 1):
            best = max(best, k)          # 同一个父本分叉：分叉后那一场 o 写得更早，前缀算 o 的
    return best + 1


def run_for(b, idx, chars):
    cands = sorted(glob.glob(f'{b}/runs/*-scene-{idx:04d}'))
    # 最新的那次；不对就往前找字数对得上的（撤回重写过的场次会有多次）
    for d in reversed(cands):
        try:
            r = load(d + '/report.json')
        except Exception:
            continue
        if r.get('chars') == chars:
            return d, r, len(cands)
    return None, None, len(cands)


def picks(ctx, step, section):
    for s in ctx.get(step, []):
        if s.get('name') == section:
            return s
    return None


def analyze(b, start):
    st = load(b + '/state.json')
    hooks = st['hooks']
    scenes = st['scenes']
    by_idx = {s['index']: s for s in scenes}
    gen = [s['index'] for s in scenes if s['source'] == 'generated']
    last = scenes[-1]['index']
    opened = defaultdict(list)
    resolved = defaultdict(list)
    for h in hooks:
        opened[h['opened']].append(h)
        if h['status'] == 'resolved':
            resolved[h['resolved']].append(h)
    hook_by_id = {h['id']: h for h in hooks}

    def open_before(i):
        return [h for h in hooks if h['opened'] < i and (h['status'] == 'open' or h['resolved'] >= i)]

    texts = {}
    for i in by_idx:
        p = f'{b}/scenes/{i:04d}.txt'
        texts[i] = open(p, encoding='utf8').read() if os.path.exists(p) else ''

    rows = []
    advanced_count = Counter()  # 每条悬念被多少场的规划列为要推进
    advanced_scenes = defaultdict(list)
    oldest_pinned = Counter()
    oldest_pinned_adv = Counter()
    for i in gen:
        d, rep, nruns = run_for(b, i, by_idx[i]['chars'])
        row = {'scene': i, 'run': os.path.basename(d) if d else None, 'runsForIndex': nruns}
        ob = open_before(i)
        row['openBefore'] = len(ob)
        row['opened'] = len(opened[i])
        row['resolved'] = len(resolved[i])
        row['openAfter'] = len(open_before(i + 1))
        row['resolvedAges'] = [i - h['opened'] for h in resolved[i]]
        row['resolvedIds'] = [h['id'] for h in resolved[i]]
        if rep:
            raw_plan = load(d + '/plan-raw.json') if os.path.exists(d + '/plan-raw.json') else rep['plan']
            ex = load(d + '/extract.json') if os.path.exists(d + '/extract.json') else {}
            ctx = load(d + '/context.json') if os.path.exists(d + '/context.json') else {}
            row['rawAdvance'] = raw_plan.get('advanceHooks', [])
            row['advance'] = rep['plan']['advanceHooks']
            row['planGoal'] = rep['plan']['goal']
            row['planBeats'] = rep['plan']['beats']
            row['newCharacter'] = rep['plan'].get('newCharacter', '')
            row['rawNewHooks'] = len(ex.get('newHooks', []))
            row['rawResolved'] = len(ex.get('resolvedHooks', []))
            rj = Counter(x['kind'] for x in rep.get('rejected', []))
            row['rejNewHooks'] = rj.get('新悬念', 0)
            row['rejResolved'] = rj.get('已解决的悬念', 0)
            row['rejPlanHooks'] = rj.get('规划里的悬念', 0)
            row['attempts'] = len(rep.get('attempts', []))
            ph = picks(ctx, 'plan', 'hooks')
            eh = picks(ctx, 'extract', 'hooks')
            row['planShown'] = [p['key'] for p in ph['picks']] if ph and 'picks' in ph else None
            row['planShownWhy'] = Counter(p['why'] for p in ph['picks']) if ph and 'picks' in ph else None
            row['extractShown'] = [p['key'] for p in eh['picks']] if eh and 'picks' in eh else None
            row['planHooksTruncated'] = ph.get('truncated') if ph else None
            if ph and 'picks' in ph:
                for p in ph['picks']:
                    if p['why'] == 'oldest':
                        oldest_pinned[p['key']] += 1
                        if p['key'] in row['advance']:
                            oldest_pinned_adv[p['key']] += 1
            for hid in row['advance']:
                advanced_count[hid] += 1
                advanced_scenes[hid].append(i)
            row['advanceResolvedSame'] = [h for h in row['advance'] if h in row['resolvedIds']]
            row['advanceResolvedLater'] = [h for h in row['advance'] if h not in row['resolvedIds']
                                           and hook_by_id.get(h, {}).get('status') == 'resolved'
                                           and hook_by_id[h]['resolved'] > i]
        # 相似度
        pv = by_idx.get(i - 1)
        sb = bigrams(by_idx[i]['summary'])
        row['simSummaryPrev'] = round(jacc(sb, bigrams(pv['summary'])), 3) if pv else None
        prior = set()
        for s in scenes:
            if s['index'] < i:
                prior |= bigrams(s['summary'])
        row['summaryNovelty'] = round(1 - contain(sb, prior), 3) if prior else None
        if rep:
            pb = bigrams(rep['plan']['goal'] + '\n' + '\n'.join(rep['plan']['beats']))
            row['planInPrevText'] = round(contain(pb, bigrams(texts.get(i - 1, ''))), 3)
            row['planInOwnText'] = round(contain(pb, bigrams(texts[i])), 3)
            row['planInPrevSummary'] = round(contain(pb, bigrams(pv['summary'])) if pv else 0, 3)
        rows.append(row)

    own = [r for r in rows if r['scene'] >= start]
    return st, rows, own, advanced_count, advanced_scenes, oldest_pinned, oldest_pinned_adv, hook_by_id, last


def summarize(name, st, rows, own, adv_count, adv_scenes, oldest_pinned, oldest_adv, hook_by_id, last, start):
    hooks = st['hooks']
    def agg(rs):
        n = len(rs)
        if not n:
            return {}
        withrep = [r for r in rs if 'advance' in r]
        ages = [a for r in rs for a in r['resolvedAges']]
        planned = sum(len(r['advance']) for r in withrep)
        planned_hit = sum(len(r['advanceResolvedSame']) for r in withrep)
        planned_later = sum(len(r['advanceResolvedLater']) for r in withrep)
        resolved_ids = {h for r in rs for h in r['resolvedIds']}
        # 提取时看得到的才可能被标解决
        vis = [(r['scene'], h) for r in rs if r.get('extractShown') is not None for h in r['resolvedIds']]
        vis_ok = sum(1 for (i, h) in vis if h in next(x for x in rs if x['scene'] == i)['extractShown'])
        shown_frac = [len(r['planShown']) / r['openBefore'] for r in rs if r.get('planShown') is not None and r['openBefore']]
        ex_shown_frac = [len(r['extractShown']) / r['openBefore'] for r in rs if r.get('extractShown') is not None and r['openBefore']]
        return {
            'scenes': n,
            'range': f"{rs[0]['scene']}-{rs[-1]['scene']}",
            'opened': sum(r['opened'] for r in rs),
            'resolved': sum(r['resolved'] for r in rs),
            'openedPerScene': round(sum(r['opened'] for r in rs) / n, 2),
            'resolvedPerScene': round(sum(r['resolved'] for r in rs) / n, 2),
            'scenesOpenedGt2': sum(1 for r in rs if r['opened'] > 2),
            'scenesResolved0': sum(1 for r in rs if r['resolved'] == 0),
            'openStart': rs[0]['openBefore'],
            'openEnd': rs[-1]['openAfter'],
            'rawNewHooks': sum(r.get('rawNewHooks', 0) for r in withrep),
            'rejNewHooks': sum(r.get('rejNewHooks', 0) for r in withrep),
            'rawResolved': sum(r.get('rawResolved', 0) for r in withrep),
            'rejResolved': sum(r.get('rejResolved', 0) for r in withrep),
            'planEmptyRaw': sum(1 for r in withrep if not r['rawAdvance']),
            'planEmpty': sum(1 for r in withrep if not r['advance']),
            'planRejectedIds': sum(r.get('rejPlanHooks', 0) for r in withrep),
            'plannedIds': planned,
            'plannedResolvedSameScene': planned_hit,
            'plannedResolvedLater': planned_later,
            'resolvedNotPlanned': sum(len([h for h in r['resolvedIds'] if h not in r.get('advance', [])]) for r in withrep),
            'agesResolved': sorted(ages),
            'ageMedian': sorted(ages)[len(ages) // 2] if ages else None,
            'resolvedAge>=5': sum(1 for a in ages if a >= 5),
            'resolvedAge>=10': sum(1 for a in ages if a >= 10),
            'resolvedVisibleToExtract': f'{vis_ok}/{len(vis)}',
            'planShownMeanFracOfOpen': round(sum(shown_frac) / len(shown_frac), 2) if shown_frac else None,
            'extractShownMeanFracOfOpen': round(sum(ex_shown_frac) / len(ex_shown_frac), 2) if ex_shown_frac else None,
            'newCharacterScenes': sum(1 for r in withrep if r.get('newCharacter', '').strip()),
        }
    # 老悬念：在这本书第 start 场之前就开着的，到最后有没有被解决
    pre_open = [h for h in hooks if h['opened'] < start and (h['status'] == 'open' or h['resolved'] >= start)]
    pre_resolved = [h for h in pre_open if h['status'] == 'resolved']
    # 整本书：前一半场次开的悬念，有多少到最后解决了
    half = last // 2
    first_half = [h for h in hooks if h['opened'] <= half]
    stalled = [(hid, adv_scenes[hid], hook_by_id[hid]['status']) for hid in adv_count
               if adv_count[hid] >= 3 and hook_by_id.get(hid, {}).get('status') == 'open']
    stalled_all = [(hid, adv_scenes[hid], hook_by_id.get(hid, {}).get('status'),
                    hook_by_id.get(hid, {}).get('resolved')) for hid in adv_count if adv_count[hid] >= 3]
    return {
        'book': name.replace(ROOT + '/', ''),
        'ownStart': start,
        'lastScene': last,
        'totalHooks': len(hooks),
        'openAtEnd': sum(1 for h in hooks if h['status'] == 'open'),
        'lineage': agg(rows),
        'own': agg(own),
        'preExistingOpenAtOwnStart': len(pre_open),
        'preExistingResolvedInOwn': len(pre_resolved),
        'firstHalfHooks(opened<=%d)' % half: len(first_half),
        'firstHalfResolvedByEnd': sum(1 for h in first_half if h['status'] == 'resolved'),
        'advancedIn>=3PlansStillOpen': [(h, s) for h, s, _ in stalled],
        'advancedIn>=3Plans': stalled_all,
        'oldestPinnedTimes': sum(oldest_pinned.values()),
        'oldestPinnedDistinct': len(oldest_pinned),
        'oldestPinnedAdvanced': sum(oldest_adv.values()),
        'oldestPinnedEverResolved': sum(1 for k in oldest_pinned if hook_by_id.get(k, {}).get('status') == 'resolved'),
    }


def main():
    out_json = None
    if '--json' in sys.argv:
        out_json = sys.argv[sys.argv.index('--json') + 1]
    show_scenes = '--scenes' in sys.argv
    bs = books()
    H = {b: scene_hashes(b) for b in bs}
    allres = []
    for b in bs:
        start = own_start(b, bs, H)
        st, rows, own, ac, asc, op, oa, hb, last = analyze(b, start)
        s = summarize(b, st, rows, own, ac, asc, op, oa, hb, last, start)
        s['rows'] = rows
        allres.append(s)
        print('=' * 100)
        print(s['book'], f"own scenes {start}-{last}", 'hooks total', s['totalHooks'], 'open at end', s['openAtEnd'])
        for k in ('own', 'lineage'):
            a = dict(s[k])
            a.pop('agesResolved', None)
            print(' ', k, json.dumps(a, ensure_ascii=False))
        print('  ages(own)', s['own'].get('agesResolved'))
        print('  preExistingOpenAtOwnStart', s['preExistingOpenAtOwnStart'], 'resolvedInOwn', s['preExistingResolvedInOwn'])
        print('  firstHalf', [(k, v) for k, v in s.items() if k.startswith('firstHalf')])
        print('  advanced in >=3 plans:', s['advancedIn>=3Plans'])
        print('  oldest pinned: times', s['oldestPinnedTimes'], 'distinct', s['oldestPinnedDistinct'],
              'advanced', s['oldestPinnedAdvanced'], 'everResolved', s['oldestPinnedEverResolved'])
        if show_scenes:
            for r in rows:
                print('   s%02d open %2d->%2d +%d -%d raw+%s rej+%s rawRes %s rejRes %s adv %s raw %s hit %s shownP %s shownE %s simSum %s nov %s planPrev %s planOwn %s att %s' % (
                    r['scene'], r['openBefore'], r['openAfter'], r['opened'], r['resolved'], r.get('rawNewHooks'),
                    r.get('rejNewHooks'), r.get('rawResolved'), r.get('rejResolved'), r.get('advance'), r.get('rawAdvance'),
                    r.get('advanceResolvedSame'), len(r['planShown']) if r.get('planShown') is not None else '-',
                    len(r['extractShown']) if r.get('extractShown') is not None else '-', r.get('simSummaryPrev'),
                    r.get('summaryNovelty'), r.get('planInPrevText'), r.get('planInOwnText'), r.get('attempts')))
    if out_json:
        with open(out_json, 'w', encoding='utf8') as f:
            json.dump(allres, f, ensure_ascii=False, indent=1, default=lambda o: dict(o))


if __name__ == '__main__':
    main()
