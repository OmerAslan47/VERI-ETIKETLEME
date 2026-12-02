// Pure id allocator for text spans (`s<n>`) and relations (`r<n>`), skipping both live and reserved (kept) ids.

export function nextId(
  prefix: 's' | 'r',
  existing: readonly { id: string }[],
  reserved: Iterable<string> = [],
): string {
  const used = new Set(reserved);
  for (const item of existing) used.add(item.id);
  let n = 1;
  while (used.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}
