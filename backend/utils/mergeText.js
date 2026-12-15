const { TextDecoder } = require('node:util');

const MAX_MATRIX_CELLS = 2_000_000;

function readMergeText(bytes) {
  if (!bytes) return '';
  if (bytes.includes(0)) return null;
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return /[\x01-\x08\x0b\x0c\x0e-\x1f]/.test(text) ? null : text;
  } catch {
    return null;
  }
}

function linesOf(text) {
  return text.match(/[^\n]*\n|[^\n]+$/g) || [];
}

function lineEdits(base, side) {
  let left = 0;
  let right = 0;
  while (left < base.length && left < side.length && base[left] === side[left]) left++;
  while (right < base.length - left && right < side.length - left &&
      base[base.length - 1 - right] === side[side.length - 1 - right]) right++;
  const from = base.slice(left, base.length - right);
  const to = side.slice(left, side.length - right);
  if (from.length === 0 || to.length === 0) {
    return from.length || to.length ? [{ start: left, end: left + from.length, lines: to }] : [];
  }

  const width = to.length + 1;
  const count = (from.length + 1) * width;
  if (count > MAX_MATRIX_CELLS) return null;
  const matches = new Uint32Array(count);
  for (let i = from.length - 1; i >= 0; i--) {
    for (let j = to.length - 1; j >= 0; j--) {
      matches[i * width + j] = from[i] === to[j]
        ? 1 + matches[(i + 1) * width + j + 1]
        : Math.max(matches[(i + 1) * width + j], matches[i * width + j + 1]);
    }
  }

  const edits = [];
  let edit = null;
  let i = 0;
  let j = 0;
  while (i < from.length || j < to.length) {
    if (i < from.length && j < to.length && from[i] === to[j]) {
      edit = null;
      i++;
      j++;
      continue;
    }
    if (!edit) {
      edit = { start: left + i, end: left + i, lines: [] };
      edits.push(edit);
    }
    if (j < to.length && (i === from.length || matches[i * width + j + 1] > matches[(i + 1) * width + j])) {
      edit.lines.push(to[j++]);
    } else {
      edit.end = left + ++i;
    }
  }
  return edits;
}

function editedRange(base, start, end, edits) {
  const output = [];
  let cursor = start;
  for (const edit of edits) {
    output.push(base.slice(cursor, edit.start).join(''), edit.lines.join(''));
    cursor = edit.end;
  }
  output.push(base.slice(cursor, end).join(''));
  return output.join('');
}

function mergeText(baseText, oursText, theirsText) {
  const base = linesOf(baseText);
  const ours = lineEdits(base, linesOf(oursText));
  const theirs = lineEdits(base, linesOf(theirsText));
  if (!ours || !theirs) return null;
  const edits = [
    ...ours.map((edit) => ({ ...edit, side: 'ours' })),
    ...theirs.map((edit) => ({ ...edit, side: 'theirs' })),
  ].sort((first, second) => first.start - second.start || first.end - second.end);

  const parts = [];
  const regions = [];
  let cursor = 0;
  for (let index = 0; index < edits.length;) {
    const start = edits[index].start;
    let end = edits[index].end;
    const grouped = { ours: [], theirs: [] };
    do {
      const edit = edits[index++];
      grouped[edit.side].push(edit);
      end = Math.max(end, edit.end);
    } while (index < edits.length && (edits[index].start < end || edits[index].start === start));

    parts.push(base.slice(cursor, start).join(''));
    const left = editedRange(base, start, end, grouped.ours);
    const right = editedRange(base, start, end, grouped.theirs);
    if (!grouped.ours.length || !grouped.theirs.length || left === right) {
      parts.push(grouped.ours.length ? left : right);
    } else {
      const region = regions.length;
      parts.push(region);
      regions.push({
        index: region,
        startLine: start + 1,
        base: base.slice(start, end).join(''),
        ours: left,
        theirs: right,
        before: base.slice(Math.max(0, start - 3), start).join(''),
        after: base.slice(end, end + 3).join(''),
      });
    }
    cursor = end;
  }
  parts.push(base.slice(cursor).join(''));
  return { parts, regions };
}

module.exports = { mergeText, readMergeText };
