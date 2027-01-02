import MarkdownIt, { type Token } from 'markdown-it/browser';
import { imageRefs } from '../media';
import { richBlocks } from './richBlocks';

// Only tokenize. React components render the result, never raw HTML. The existing embed
// parsers retain exact image paths and protect literal pipes in table cells.
const md = new MarkdownIt({ html: false, linkify: true }).disable(['image', 'table']);
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });

export function inlineTokens(cell: string) {
  return md.parseInline(cell, {})[0].children!;
}

export function* replyParts(text: string) {
  const images = imageRefs(text);
  const blocks = richBlocks(text);
  const embeds = blocks.length ? [...blocks, ...images].sort((a, b) => a.start - b.start) : images;
  let cursor = 0;
  for (const embed of embeds) {
    if (embed.start < cursor) continue;
    if (embed.start > cursor) yield { type: 'markdown' as const, start: cursor, tokens: md.parse(text.slice(cursor, embed.start), {}) };
    yield embed;
    cursor = embed.end;
  }
  if (cursor < text.length) yield { type: 'markdown' as const, start: cursor, tokens: md.parse(text.slice(cursor), {}) };
}

function plain(tokens: Token[]): string {
  let result = '';
  for (const token of tokens) {
    if (token.type === 'inline') result += plain(token.children!) + '\n';
    else if (token.type === 'softbreak' || token.type === 'hardbreak') result += '\n';
    else result += token.content;
  }
  return result;
}

export function spokenText(text: string) {
  let spoken = '';
  for (const part of replyParts(text)) {
    if (!('type' in part)) spoken += ` ${part.alt} `;
    else if (part.type === 'markdown') spoken += plain(part.tokens);
    else if (part.type === 'mermaid') spoken += ' Diagram. ';
    else {
      const headers = part.headers.map(header => plain(inlineTokens(header)));
      for (const row of part.rows) spoken += row.map((cell, i) => `${headers[i]}: ${plain(inlineTokens(cell))}`).join(', ') + '. ';
    }
  }
  return spoken.replaceAll('\ufffc', ' ').trim();
}
