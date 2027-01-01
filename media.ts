type ImageRef = { start: number; end: number; src: string; alt: string };

const tagName = /<(\/?)([a-z][\w:-]*)(?=[\s/>])/iy;
const attributeName = /[^\s"'<>/=]+/y;
const unquotedValue = /[^\s"'`=<>]+/y;
const spaces = /\s*/y;
const blockPrefix = /(?: {0,3}>[ \t]?)*[ \t]*/y;
const listPrefix = /(?:[-+*]|\d{1,9}[.)])[ \t]{1,4}/y;
const fenceRun = /`{3,}|~{3,}/y;
const inlineEnd = /`+|\n[ \t\r]*(?=\n|`{3}|~{3})/g;
const altDelimiter = /\\[^\r\n]|[\[\]]/g;
const markdownEscape = /\\([!-/:-@\[-`{-~ ])/g;
const htmlEscape = /\\([\\"'])/g;

function whitespace(text: string, at: number) {
  spaces.lastIndex = at;
  spaces.exec(text);
  return spaces.lastIndex;
}

function entities(value: string) {
  return value.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, entity => {
    switch (entity.toLowerCase()) {
      case '&amp;': return '&';
      case '&lt;': return '<';
      case '&gt;': return '>';
      case '&quot;': return '"';
      case '&apos;': return "'";
    }
    const hex = entity[2].toLowerCase() === 'x';
    const point = Number.parseInt(entity.slice(hex ? 3 : 2, -1), hex ? 16 : 10);
    return point > 0 && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff)
      ? String.fromCodePoint(point) : '\ufffd';
  });
}

function quoted(text: string, at: number, limit = text.length) {
  const escaped = text[at] === '\\';
  const quote = text[at + Number(escaped)];
  if (quote !== '"' && quote !== "'") return;
  const start = at + 1 + Number(escaped);
  for (let end = text.indexOf(quote, start); end >= 0 && end < limit; end = text.indexOf(quote, end + 1)) {
    let slash = end;
    while (slash > start && text[slash - 1] === '\\') slash--;
    const count = end - slash;
    // A string-escaped tag has escaped delimiters but may also contain escaped quotes.
    if (escaped ? count % 4 === 1 : count % 2 === 0) {
      return { start, stop: end - Number(escaped), end: end + 1, escaped };
    }
  }
}

function htmlTag(text: string, start: number) {
  tagName.lastIndex = start;
  const tag = tagName.exec(text);
  if (!tag) return;
  const name = tag[2].toLowerCase();
  const closing = Boolean(tag[1]);
  const image = !closing && name === 'img';
  let end = tagName.lastIndex;
  let src: string | undefined;
  let alt: string | undefined;
  for (;;) {
    const at = whitespace(text, end);
    if (text[at] === '>' || (text[at] === '/' && text[at + 1] === '>')) {
      return { name, closing, end: at + (text[at] === '>' ? 1 : 2), src, alt };
    }
    if (at === end) return;
    attributeName.lastIndex = at;
    const match = attributeName.exec(text);
    if (!match) return;
    end = attributeName.lastIndex;
    const equal = whitespace(text, end);
    const key = image ? match[0].toLowerCase() : '';
    let value = '';
    if (text[equal] === '=') {
      const at = whitespace(text, equal + 1);
      const bounds = quoted(text, at);
      if (bounds) end = bounds.end;
      else {
        unquotedValue.lastIndex = at;
        if (!unquotedValue.exec(text)) return;
        end = unquotedValue.lastIndex;
      }
      if (key === 'src' || key === 'alt') {
        value = text.slice(bounds?.start ?? at, bounds?.stop ?? end);
        if (bounds?.escaped) value = value.replace(htmlEscape, '$1');
        value = entities(value.replace(htmlEscape, '$1'));
      }
    }
    if (key === 'src') src ??= value.replace(/\r?\n[ \t]*/g, '');
    if (key === 'alt') alt ??= value;
  }
}

function markdownImage(text: string, start: number, endOfLine: number): ImageRef | undefined {
  let depth = 0;
  let altEnd = -1;
  altDelimiter.lastIndex = start + 2;
  for (let delimiter; (delimiter = altDelimiter.exec(text)) && delimiter.index < endOfLine;) {
    if (delimiter[0] === '[') {
      if (++depth > 32) return;
    } else if (delimiter[0] === ']') {
      if (depth) depth--;
      else { altEnd = delimiter.index; break; }
    }
  }
  if (altEnd === -1 || text[altEnd + 1] !== '(') return;
  const from = whitespace(text, altEnd + 2);
  if (from >= endOfLine) return;
  const angle = text[from] === '<';
  const pathStart = from + Number(angle);
  let pathEnd: number | undefined;
  const result = (end: number, to: number) => ({
    start, end, src: entities(text.slice(pathStart, to).replace(markdownEscape, '$1')),
    alt: entities(text.slice(start + 2, altEnd).replace(markdownEscape, '$1')),
  });
  for (let i = pathStart; i < endOfLine; i++) {
    const char = text[i];
    if (pathEnd === undefined && char === '\\' && i + 1 < endOfLine) {
      i++;
    } else if (angle && pathEnd === undefined) {
      if (char === '>') pathEnd = i;
      else if (char === '<') return;
    } else if (char === ')') {
      if (depth) depth--;
      else {
        let to = pathEnd ?? i;
        if (pathEnd === undefined) {
          while (to > pathStart && /[ \t\r]/.test(text[to - 1])) {
            let slash = to - 1;
            while (slash > pathStart && text[slash - 1] === '\\') slash--;
            if ((to - 1 - slash) % 2) break;
            to--;
          }
        }
        return to > pathStart ? result(i + 1, to) : undefined;
      }
    } else if (!depth && (char === ' ' || char === '\t')) {
      const title = whitespace(text, i);
      if (title >= endOfLine) return;
      if (text[title] === '"' || text[title] === "'") {
        const bounds = quoted(text, title, endOfLine);
        const close = bounds && whitespace(text, bounds.end);
        if (close !== undefined && close < endOfLine && text[close] === ')') {
          return (pathEnd ?? i) > pathStart ? result(close + 1, pathEnd ?? i) : undefined;
        }
      }
      i = title - 1;
    } else if (pathEnd !== undefined || char === '<') {
      return;
    } else if (char === '(') {
      depth++;
    }
  }
}

function nextLine(text: string, at: number) {
  const newline = text.indexOf('\n', at);
  return newline === -1 ? text.length : newline + 1;
}

function fenceAt(text: string, at: number, opener: boolean, list = false) {
  blockPrefix.lastIndex = at;
  const prefix = blockPrefix.exec(text)![0];
  const quote = prefix.lastIndexOf('>');
  const quotes = quote < 0 ? 0 : prefix.split('>').length - 1;
  const indent = prefix.slice(quote + 1 + Number(quote >= 0 && /[ \t]/.test(prefix[quote + 1] ?? '')));
  const content = at + prefix.length;
  const indented = !list && (indent.length >= 4 || indent.includes('\t'));
  if (indented) return { indented, quotes, end: content };
  listPrefix.lastIndex = content;
  if (opener) list = Boolean(listPrefix.exec(text));
  fenceRun.lastIndex = opener && list ? listPrefix.lastIndex : content;
  const run = fenceRun.exec(text)?.[0];
  return { run, quotes, end: fenceRun.lastIndex, list };
}

function blockEnd(text: string, start: number) {
  const open = fenceAt(text, start, true);
  if (open.indented) return nextLine(text, start);
  if (!open.run) return start;
  let i = nextLine(text, open.end);
  if (open.run[0] === '`') {
    const tick = text.indexOf('`', open.end);
    if (tick >= 0 && tick < i) return start;
  }
  while (i < text.length) {
    const close = fenceAt(text, i, false, open.list);
    if (close.quotes < open.quotes) return i;
    const next = nextLine(text, i);
    if (close.run && close.run[0] === open.run[0] && close.run.length >= open.run.length &&
      /^[ \t\r]*\n?$/.test(text.slice(close.end, next))) return next;
    i = next;
  }
  return i;
}

// The iterator lets the workstation stop after its registration budget without materializing all matches.
export function* iterateImageRefs(text: string): Generator<ImageRef, void> {
  if (!text.includes('![') && !text.includes('<')) return;
  let lineEnd = -1;
  for (let i = 0; i < text.length;) {
    if (i === 0 || text[i - 1] === '\n') {
      const end = blockEnd(text, i);
      if (end > i) { i = end; continue; }
    }
    if (text[i] === '\\' && /[!-/:-@\[-`{-~]/.test(text[i + 1] ?? '')) {
      i += 2;
    } else if (text[i] === '`') {
      let at = i + 1;
      while (text[at] === '`') at++;
      const length = at - i;
      inlineEnd.lastIndex = at;
      for (let close; (close = inlineEnd.exec(text)) && close[0][0] === '`';) {
        if (close[0].length === length) { at = inlineEnd.lastIndex; break; }
      }
      i = at;
    } else if (text.startsWith('<!--', i)) {
      const close = text.indexOf('-->', i + 4);
      i = close < 0 ? text.length : close + 3;
    } else if (text[i] === '<') {
      const tag = htmlTag(text, i);
      if (!tag) { i++; continue; }
      if (tag.src) yield { start: i, end: tag.end, src: tag.src, alt: tag.alt ?? '' };
      i = tag.end;
      if (!tag.closing && /^(?:pre|code|samp|kbd|script|style|textarea|xmp)$/.test(tag.name)) {
        const close = new RegExp(`</${tag.name}\\s*>`, 'gi');
        close.lastIndex = i;
        i = close.exec(text) ? close.lastIndex : text.length;
      }
    } else if (text[i] === '!' && text[i + 1] === '[') {
      if (i >= lineEnd) {
        const newline = text.indexOf('\n', i);
        lineEnd = newline < 0 ? text.length : newline;
      }
      const ref = markdownImage(text, i, lineEnd);
      if (ref) { yield ref; i = ref.end; }
      else i++;
    } else i++;
  }
}

export function imageRefs(text: string): ImageRef[] {
  return Array.from(iterateImageRefs(text));
}
