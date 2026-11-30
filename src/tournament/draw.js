/**
 * Performs a Fisher-Yates random draw assigning all tribes into `groupCount` balanced groups.
 * Accepts an optional `rng` function (returning [0, 1)) for deterministic testing.
 */
export function performDraw(tribes, groupCount, rng = Math.random) {
  const ids = tribes.map((t) => t.id);
  for (let i = ids.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = ids[i];
    ids[i] = ids[j];
    ids[j] = tmp;
  }

  const groups = Array.from({ length: groupCount }, () => []);
  for (let i = 0; i < ids.length; i += 1) {
    groups[i % groupCount].push(ids[i]);
  }

  return groups;
}
