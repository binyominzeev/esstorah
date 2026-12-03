export function initiallySelectedNames(proposals: { id: number; hebrew_match?: boolean }[]): Set<number> {
  return new Set(proposals.filter((proposal) => proposal.hebrew_match !== false).map((proposal) => proposal.id));
}

export function highlightNameChanges(text: string, other: string): { text: string; changed: boolean }[] {
  const tokens = (value: string) => value.match(/[\p{L}\p{M}]+(?:[-־][\p{L}\p{M}]+)*|[^\p{L}\p{M}]+/gu) ?? [];
  const parts = tokens(text);
  const comparison = tokens(other);
  if (parts.length === comparison.length) {
    return parts.map((part, index) => ({ text: part, changed: part !== comparison[index] }));
  }
  let start = 0;
  while (start < text.length && start < other.length && text[start] === other[start]) start++;
  let end = text.length;
  let otherEnd = other.length;
  while (end > start && otherEnd > start && text[end - 1] === other[otherEnd - 1]) { end--; otherEnd--; }
  return [
    { text: text.slice(0, start), changed: false },
    { text: text.slice(start, end), changed: true },
    { text: text.slice(end), changed: false },
  ];
}
