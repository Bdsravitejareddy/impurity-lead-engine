// Close-match search: used only when a search finds nothing exact, so a typo
// ("issac", "ciechanovr", "sun pharm") still finds the person, company or molecule.

/** Edit distance with swapped neighbours counted as one edit ("issac" → "isaac" is 1). */
export function editDistance(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
  }
  return d[a.length][b.length]
}

const tokens = (s: string) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter(w => w.length > 1)
// Edits allowed for a typed word: none for short words (prefix only), 1 for 4–5 letters, 2 for longer.
const allowed = (n: number) => (n <= 3 ? 0 : n <= 5 ? 1 : 2)

/** How far the query is from the text (lower is closer), or null when some typed word matches nothing. */
export function closeScore(query: string, text: string): number | null {
  const q = tokens(query), ws = tokens(text)
  if (!q.length || !ws.length) return null
  let total = 0
  for (const t of q) {
    let best = Infinity
    for (const w of ws) {
      if (w.startsWith(t)) { best = 0; break }
      const max = allowed(t.length)
      if (!max || Math.abs(w.length - t.length) > max + 3) continue
      // Compare with the word, and with its start, so a partly typed long word still matches.
      const d = Math.min(editDistance(t, w), w.length > t.length ? editDistance(t, w.slice(0, t.length)) + 0.5 : Infinity)
      if (d <= max && d < best) best = d
    }
    if (best === Infinity) return null
    total += best
  }
  return total
}

/** Items whose text is close to the query, closest first. */
export function closeMatches<T>(items: T[], query: string, textOf: (item: T) => string, limit = 25): T[] {
  if (tokens(query).join('').length < 3) return []
  return items
    .map((item, i) => ({ item, i, s: closeScore(query, textOf(item)) }))
    .filter((x): x is { item: T; i: number; s: number } => x.s !== null)
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .slice(0, limit)
    .map(x => x.item)
}
