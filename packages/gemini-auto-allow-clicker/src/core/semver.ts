// 语义化版本号解析与比较工具

export function parseSemverParts(ver: unknown): number[] {
  const cleaned = String(ver || '')
    .trim()
    .replace(/^v/i, '')
    .split('-')[0];
  if (!cleaned) return [];
  return cleaned.split('.').map((part) => {
    const num = Number.parseInt(part, 10);
    return Number.isFinite(num) && num >= 0 ? num : 0;
  });
}

export function compareSemver(a: unknown, b: unknown): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}
