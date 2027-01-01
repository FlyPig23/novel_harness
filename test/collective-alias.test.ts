import { expect, test } from 'vitest';
import { emptyState } from '../src/book.js';
import { mergeCharacters, type RelationReject } from '../src/relations.js';

function cast(text: string, names: string[], aliases: string[]) {
  const state = emptyState();
  const rejected: RelationReject[] = [];
  mergeCharacters(state, names.map((name) => ({ name, aliases, status: '', traits: '' })), text, 1, rejected, []);
  return { characters: state.characters, rejected };
}

test('同一称谓指一对人时，先提到谁都不会拿到这个称谓', () => {
  for (const names of [['男人', '女人'], ['女人', '男人']]) {
    const { characters, rejected } = cast('小夫妻进门，男人拿钱，女人开票。两人都不说话。', names, ['小夫妻', '两人']);
    expect(characters.map((c) => c.name)).toEqual(names);
    expect(characters.every((c) => !c.aliases)).toBe(true);
    expect(rejected).toHaveLength(4);
  }
});

test('a collective label cannot rename a couple after one member', () => {
  const { characters } = cast('The young couple waited. Tom and Anna took turns.', ['The young couple', 'Tom', 'Anna'], ['The young couple']);
  expect(characters.map((c) => c.name)).toEqual(['The young couple', 'Tom', 'Anna']);
  expect(characters.every((c) => !c.aliases)).toBe(true);
});

test('提取器调换姓名和称呼的位置时，也不把个人并入集体', () => {
  const { characters } = cast('赵平牵着妻子的手。两口子都来了。', ['赵平', '两口子'], ['赵平']);
  expect(characters.map((c) => c.name)).toEqual(['赵平', '两口子']);
});

test('保留个人称呼、名字里含有群体词的角色和明确笔名', () => {
  const zh = cast('林安是二叔，笔名“众人”，外号小夫妻店长。', ['林安'], ['二叔', '众人', '小夫妻店长']);
  expect(zh.characters[0]?.aliases).toEqual(['二叔', '众人', '小夫妻店长']);
  const en = cast('Jane writes under the pen name “The Twins”. She plays Captain Flowers.', ['Jane'], ['The Twins', 'Captain Flowers']);
  expect(en.characters[0]?.aliases).toEqual(['The Twins', 'Captain Flowers']);
});
