/** The UI language belongs to the request. Concurrent tabs can use different
 * languages for the same book. Never use it to choose prompts or alter prose. */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Language } from './book.js';

type Messages = { language: Language; variants?: Map<string, Record<Language, string>> };
const messages = new AsyncLocalStorage<Messages>();

export function withDiagnostics<T>(language: Language, fn: () => T, bilingual = false): T {
  return messages.run({ language, variants: bilingual ? new Map() : undefined }, fn);
}

/** Pair the two versions at the point that knows how to describe the failure.
 * Keep the original Error subtype, status, cause and paths. */
export function diagnostic(zh: string, en: string, fallback: Language = 'zh'): string {
  const ctx = messages.getStore();
  const pair = { zh, en };
  const selected = pair[ctx?.language ?? fallback];
  ctx?.variants?.set(selected, pair);
  return selected;
}

export function pairedText(text: string, language: Language): string | undefined {
  return messages.getStore()?.variants?.get(text)?.[language];
}

export function diagnosticText(text: string, language: Language): string {
  return pairedText(text, language) ?? text;
}
