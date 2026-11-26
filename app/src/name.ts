/**
 * Friend's name for the glasses: the glasses font silently drops unknown glyphs,
 * so keep only basic Latin letters, digits, space, hyphen and apostrophe.
 * Accents are folded first (José -> JOSE) so a name is not cut mid-word.
 */
export function displayName(firstName: string | null | undefined): string {
  const cleaned = (firstName ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // combining accents
    .replace(/[^A-Za-z0-9 '-]/g, '') // emoji and everything else
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 12)
    .trim()
    .toUpperCase()
  return cleaned || 'FRIEND'
}
