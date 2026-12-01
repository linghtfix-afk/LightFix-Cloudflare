export function normalizePoleInput(value) {
  const text = String(value ?? '').trim().toUpperCase();
  const digits = text.startsWith('T') ? text.slice(1) : text;
  return /^\d{1,4}$/.test(digits) ? `T${digits.padStart(4, '0')}` : null;
}

export function parsePoleList(value) {
  const entries = String(value ?? '').trim().split(/[\s,，]+/).filter(Boolean);
  const poles = [], seen = new Set(), invalid = [], duplicates = [];
  for (const entry of entries) {
    const pole = normalizePoleInput(entry);
    if (!pole) invalid.push(entry);
    else if (seen.has(pole)) duplicates.push(pole);
    else { seen.add(pole); poles.push(pole); }
  }
  return { poles, invalid, duplicates, tooMany: entries.length > 100 };
}
