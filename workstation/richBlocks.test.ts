import { expect, test } from 'bun:test';
import { richBlocks } from '../mobile/richBlocks';

test('preserves adjacent prose and image text via exact UTF-16 spans', () => {
  const before = '📊 Overview\r\n';
  const table = 'Plan | Cost\r\n:--- | ---:\r\nBasic | $12';
  const between = '\r\n![A chart](chart.png)\r\n';
  const source = 'sequenceDiagram\r\n  Client->>Service: Ask';
  const diagram = '```mermaid\r\n' + source + '\r\n```';
  const text = before + table + between + diagram + '\r\nClosing note';
  const diagramStart = before.length + table.length + between.length;
  expect(richBlocks(text)).toEqual([
    { type: 'table', start: before.length, end: before.length + table.length, headers: ['Plan', 'Cost'], rows: [['Basic', '$12']] },
    { type: 'mermaid', start: diagramStart, end: diagramStart + diagram.length, source },
  ]);
});

test('splits only structural pipes, including beside differing backtick runs', () => {
  const text = [
    '| Option | Expression |',
    '| :---: | --- |',
    '| A \\| B | ``x ` y | z`` |',
    '| C \\\\| `literal \\| pipe` |',
    'D | unmatched `',
    '| E |',
    'This is prose | not a table row | with this extra field',
  ].join('\n');
  expect(richBlocks(text)).toEqual([{
    type: 'table', start: 0, end: text.indexOf('\nThis'), headers: ['Option', 'Expression'],
    rows: [['A | B', '``x ` y | z``'], ['C \\', '`literal | pipe`'], ['D', 'unmatched `'], ['E', '']],
  }]);
});

test('keeps fenced examples and unfinished Mermaid literal', () => {
  const examples = [
    '````md',
    '```mermaid',
    'flowchart TD; A --> B',
    '```',
    '| Example | Table |',
    '| --- | --- |',
    '````',
    '- ```text',
    '  | Example | Table |',
    '  | --- | --- |',
    '  ```',
    '',
  ].join('\n');
  const source = 'flowchart TD; C --> D';
  const diagram = `~~~ Mermaid\n${source}\n~~~~`;
  const unfinished = '\n```mermaid\n| Example | Table |\n| --- | --- |';
  expect(richBlocks(examples + diagram + unfinished)).toEqual([
    { type: 'mermaid', source, start: examples.length, end: examples.length + diagram.length },
  ]);
});

test('requires a valid separator instead of guessing from prose or Setext headings', () => {
  expect(richBlocks('Some heading\n---\na | b\nfirst | second\nA | B | C\n--- | ---\n'))
    .toEqual([]);
});
