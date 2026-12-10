/** Read every page of a long list (500 at a time) so an export or printout is complete, not just what is on screen. */
export async function fetchAllPages<T>(page: (offset: number, size: number) => Promise<T[]>, total: number, size = 500, cap = 50000): Promise<{ rows: T[]; capped: boolean }> {
  const rows: T[] = [];
  const want = Math.min(total, cap);
  for (let offset = 0; offset < want; offset += size) {
    const part = await page(offset, size);
    rows.push(...part);
    if (part.length < size) break;
  }
  return { rows, capped: total > cap };
}
