// A line diff for the "What changed" screen. Pure.
//
// Longest common subsequence over lines, read forwards so that inside a replaced stretch
// the removed lines come before the added ones. Past `CELL_LIMIT` cells the middle is
// shown as all removed then all added (after the common start and end), which stays
// correct and costs nothing on a huge note.

export type DiffLine = { kind: "same" | "added" | "removed"; text: string };

const CELL_LIMIT = 4_000_000;

function lines(text: string): string[] {
  if (text === "") return [];
  return text.replace(/\r\n/g, "\n").split("\n");
}

export function lineDiff(before: string, after: string): DiffLine[] {
  const a = lines(before);
  const b = lines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffLine[] = a.slice(0, start).map((text) => ({ kind: "same", text }));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  if (n * m > CELL_LIMIT) {
    for (const text of midA) out.push({ kind: "removed", text });
    for (const text of midB) out.push({ kind: "added", text });
  } else {
    // dp[i][j]: common lines of midA[i..] and midB[j..].
    const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        out.push({ kind: "same", text: midA[i] });
        i++;
        j++;
      } else if (i < n && (j >= m || dp[i + 1][j] >= dp[i][j + 1])) {
        out.push({ kind: "removed", text: midA[i] });
        i++;
      } else {
        out.push({ kind: "added", text: midB[j] });
        j++;
      }
    }
  }
  for (const text of a.slice(endA)) out.push({ kind: "same", text });
  return out;
}
