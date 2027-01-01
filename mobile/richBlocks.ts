type RichBlock =
  | { type: 'mermaid'; source: string; start: number; end: number }
  | { type: 'table'; headers: string[]; rows: string[][]; start: number; end: number };

const fenceOpen = /^( {0,3})((?:[-+*]|\d{1,9}[.)]) {1,4})?(`{3,}|~{3,})(.*)$/;
const fenceClose = /^( *)(`{3,}|~{3,})[ \t]*$/;
const indented = /^(?: {4}| {0,3}\t)/;

function tableCells(line: string, allowPlain = false) {
  if (indented.test(line)) return;
  if (!line.includes('|')) {
    const cell = allowPlain && line.trim();
    return cell ? [cell] : undefined;
  }

  const cells: string[] = [];
  let from = 0, lastPipe = -1, decoded = '';
  // Only a matching backtick run protects a pipe. An unmatched run is literal.
  let runs: RegExp | undefined;
  let noCloser: Set<number> | undefined;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && (line[i + 1] === '\\' || line[i + 1] === '|' || line[i + 1] === '`')) {
      if (line[i + 1] !== '`') {
        decoded += line.slice(from, i) + line[i + 1];
        from = i + 2;
      }
      i++;
    } else if (ch === '`') {
      const start = i;
      while (line[i + 1] === '`') i++;
      const size = i + 1 - start;
      if (noCloser?.has(size)) continue;
      const ticks = runs ??= /`+/g;
      ticks.lastIndex = i + 1;
      for (let end; (end = ticks.exec(line));) {
        if (end[0].length !== size) continue;
        const code = line.slice(start, ticks.lastIndex);
        if (code.includes('\\')) {
          decoded += line.slice(from, start) + code.replace(/\\+(?=\|)/g, run =>
            run.length % 2 ? run.slice(1) : run);
          from = ticks.lastIndex;
        }
        i = ticks.lastIndex - 1;
        break;
      }
      if (!ticks.lastIndex) (noCloser ??= new Set()).add(size);
    } else if (ch === '|') {
      const cell = (decoded + line.slice(from, i)).trim();
      if (lastPipe !== -1 || cell) cells.push(cell);
      lastPipe = i;
      from = i + 1;
      decoded = '';
    }
  }
  if (lastPipe === -1 && !allowPlain) return;
  const tail = (decoded + line.slice(from)).trim();
  if (tail) cells.push(tail);
  return cells.length ? cells : undefined;
}

// Offsets exclude the line ending following a block, leaving adjacent text intact.
export function richBlocks(text: string): RichBlock[] {
  const blocks: RichBlock[] = [];
  if (!text.includes('|') && !text.includes('```') && !text.includes('~~~')) return blocks;
  const newline = /\r\n?|\n/g;
  function lineAt(start: number) {
    newline.lastIndex = start;
    const end = newline.exec(text)?.index ?? text.length;
    return { start, end, next: newline.lastIndex || text.length, body: text.slice(start, end) };
  }

  let line = lineAt(0);
  while (line.start < text.length) {
    const { start, next, body } = line;
    const open = fenceOpen.exec(body);
    if (open && (open[3][0] === '~' || !open[4].includes('`'))) {
      const [, spaces, list, run, info] = open;
      const indent = list ? spaces.length + list.length : 0;
      for (line = lineAt(next); line.start < text.length; line = lineAt(line.next)) {
        if (list && line.body.trim() && line.body.search(/\S/) < indent) break;
        const close = fenceClose.exec(line.body);
        if (!close || close[1].length > indent + 3 || close[2][0] !== run[0] || close[2].length < run.length) continue;
        if (/^mermaid(?:\s|$)/i.test(info.trim())) {
          const source = text.slice(next, line.start).replace(/(?:\r\n?|\n)$/, '');
          blocks.push({ type: 'mermaid', source, start, end: line.end });
        }
        line = lineAt(line.next);
        break;
      }
      continue;
    }

    const delimiter = lineAt(next);
    line = delimiter;
    if (!/^[ \t|:-]+$/.test(delimiter.body)) continue;
    const headers = tableCells(body, delimiter.body.includes('|'));
    if (!headers) continue;
    const markers = tableCells(delimiter.body, true);
    if (markers?.length !== headers.length || !markers.every(marker => /^:?-+:?$/.test(marker))) continue;

    let end = delimiter.end;
    const rows: string[][] = [];
    for (line = lineAt(delimiter.next); line.start < text.length; line = lineAt(line.next)) {
      if (fenceOpen.test(line.body)) break;
      const row = tableCells(line.body);
      // Do not consume prose without a pipe or silently drop excess data.
      if (!row || row.length > headers.length) break;
      while (row.length < headers.length) row.push('');
      rows.push(row);
      end = line.end;
    }
    blocks.push({ type: 'table', headers, rows, start, end });
  }
  return blocks;
}
