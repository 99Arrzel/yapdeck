import { expect, test } from 'bun:test';
import { spokenText } from '../mobile/reply';

test('reads numbered headings, emphasized prose and link labels without Markdown punctuation', () => {
  const text = '## 1. Protect development first\n\n**Start here.** Keep *staging* private.\n\n### Next\n[Review `main`](https://example.org/docs)';
  expect(spokenText(text)).toBe('1. Protect development first\nStart here. Keep staging private.\nNext\nReview main');
});

test('keeps code literal while reading surrounding image descriptions and formatted table values', () => {
  const text = [
    '```md', '### Example', '![literal](a.png)', '**source**', '```', '',
    '<img src="plot.png" alt="Timing plot">', '',
    '| **Platform** | Time |', '| --- | --- |', '| `iOS` | **15s** |', '',
    '```mermaid', 'flowchart TD', 'A --> B', '```', '', '**Done.**',
  ].join('\n');
  expect(spokenText(text).replace(/\s+/g, ' ')).toBe(
    '### Example ![literal](a.png) **source** Timing plot Platform: iOS, Time: 15s. Diagram. Done.',
  );
});
