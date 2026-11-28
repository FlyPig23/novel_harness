/**
 * B8 reproduction, part A: take the real "输入" block (keydown + submit handlers) out of
 * web/index.html, run it against a minimal fake DOM, and replay the keyboard/composition
 * event order that each browser engine produces when the Enter key commits an IME composition.
 *
 * Event orders (documented engine behaviour, not something this script can observe):
 *  - Chrome/Edge/Firefox: keydown(key=Enter, keyCode=229, isComposing=true) -> compositionend
 *  - Safari/WebKit (macOS): compositionend -> keydown(key=Enter, keyCode=229, isComposing=false)
 *    (WebKit bug 165004; ProseMirror's inOrNearComposition() and MDN's
 *     `event.isComposing || event.keyCode === 229` advice exist because of this)
 * In both, the committed raw letters are already in textarea.value when the keydown runs in Safari.
 */
import { readFileSync } from 'node:fs';

const html = readFileSync('/Users/hangxiaozhu/Developer/agent-lab/projects/novel-harness/web/index.html', 'utf8');
const start = html.indexOf("input.addEventListener('keydown'");
const end = html.indexOf("for (const b of document.querySelectorAll('.quick button'))");
if (start < 0 || end < 0) throw new Error('handler block not found');
const block = html.slice(start, end);
console.log('--- handler block taken from web/index.html ---\n' + block.trim() + '\n---');

type Listener = (e: any) => void;
class FakeEl {
  listeners: Record<string, Listener[]> = {};
  value = '';
  style: Record<string, string> = {};
  scrollHeight = 20;
  addEventListener(t: string, f: Listener) { (this.listeners[t] ??= []).push(f); }
  dispatch(t: string, e: any) { for (const f of this.listeners[t] ?? []) f(e); }
}

function run(guard: 'original' | 'fixed', trace: 'chrome' | 'safari') {
  const input = new FakeEl();
  const form = new FakeEl() as FakeEl & { requestSubmit(): void };
  form.requestSubmit = () => form.dispatch('submit', { preventDefault() {} });
  const sent: string[] = [];
  const $ = (id: string) => (id === 'form' ? form : input);
  const autosize = () => {};
  const act = (t: string) => { sent.push(t); };
  let busy = false;
  let code = block;
  if (guard === 'fixed') {
    code = code.replace("!e.isComposing)", "!e.isComposing && e.keyCode !== 229)");
    if (code === block) throw new Error('could not apply fix');
  }
  // eslint-disable-next-line no-new-func
  new Function('input', '$', 'autosize', 'act', 'busy', code)(input, $, autosize, act, busy);

  const prefix = '林晚推开门，看见';
  const raw = 'zhouxu'; // pinyin letters the user commits verbatim with Enter
  const kd = (o: object) => ({ key: 'Enter', shiftKey: false, preventDefault() {}, ...o });

  input.value = prefix;
  input.dispatch('compositionstart', {});
  input.value = prefix + raw; // marked text shown during composition
  if (trace === 'chrome') {
    input.dispatch('keydown', kd({ keyCode: 229, isComposing: true }));
    input.dispatch('compositionend', { data: raw });
  } else {
    input.dispatch('compositionend', { data: raw });
    input.dispatch('keydown', kd({ keyCode: 229, isComposing: false }));
  }
  const afterCommit = [...sent];
  // user keeps typing, then presses a real Enter (keyCode 13) to send
  input.value += '。';
  input.dispatch('keydown', kd({ keyCode: 13, isComposing: false }));
  return { afterCommit, all: sent };
}

for (const guard of ['original', 'fixed'] as const) {
  for (const trace of ['chrome', 'safari'] as const) {
    const r = run(guard, trace);
    console.log(`${guard.padEnd(8)} guard, ${trace.padEnd(6)} order: sent on IME-commit Enter = ${JSON.stringify(r.afterCommit)}; all sends = ${JSON.stringify(r.all)}`);
  }
}
