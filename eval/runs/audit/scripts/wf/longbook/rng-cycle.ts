/** test/helpers/longbook.ts rng: s * 1103515245 exceeds 2^53, so the float LCG loses precision. Count distinct outputs. */
function rng(seed: number) { let s = seed; return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648; }
for (const seed of [7, 11, 37]) {
  const r = rng(seed); const seen = new Map<number, number>();
  let i = 0, cycleAt = -1, start = -1;
  for (; i < 200000; i++) { const v = r(); if (seen.has(v)) { cycleAt = i; start = seen.get(v)!; break; } seen.set(v, i); }
  console.log(`seed ${seed}: ${cycleAt < 0 ? 'no repeat in 200000 draws' : `enters a cycle of length ${cycleAt - start} after ${start} draws`}`);
}
