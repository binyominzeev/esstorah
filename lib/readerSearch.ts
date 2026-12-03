const hebrewMark = /[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]/u;

function normalizedText(text: string) {
  let value = "";
  const offsets: number[] = [];
  let offset = 0;
  for (const character of text) {
    if (!hebrewMark.test(character)) {
      const lower = character.toLowerCase();
      value += lower;
      for (let i = 0; i < lower.length; i++) offsets.push(offset);
    }
    offset += character.length;
  }
  return { value, offsets };
}

export function findTextMatches(text: string, query: string): { start: number; end: number }[] {
  const needle = normalizedText(query.trim()).value;
  if (!needle) return [];
  const { value, offsets } = normalizedText(text);
  const matches: { start: number; end: number }[] = [];
  let from = 0;
  while (from < value.length) {
    const index = value.indexOf(needle, from);
    if (index < 0) break;
    const start = offsets[index];
    const last = offsets[index + needle.length - 1];
    let end = last + (text.codePointAt(last)! > 0xffff ? 2 : 1);
    while (end < text.length && hebrewMark.test(text[end])) end++;
    matches.push({ start, end });
    from = index + needle.length;
  }
  return matches;
}
