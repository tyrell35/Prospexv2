// Resolve a lead's niche for audits, competitor queries, and AI visibility.
// Never default a dentist or other high-ticket clinic to "med spa".

const NAME_HINTS: Array<{ re: RegExp; niche: string }> = [
  { re: /dentist|dental|orthodont|invisalign|veneer/i, niche: 'dentist' },
  { re: /hair transplant|fue|fut clinic/i, niche: 'hair transplant' },
  { re: /physio/i, niche: 'physiotherapy' },
  { re: /dermatolog/i, niche: 'dermatology' },
  { re: /med\s*spa|medspa|medi-spa/i, niche: 'med spa' },
  { re: /aesthetic/i, niche: 'aesthetic clinic' },
  { re: /salon/i, niche: 'beauty salon' },
];

export function resolveLeadNiche(input: {
  niche?: string | null;
  business_name?: string | null;
}): string {
  const stored = (input.niche || '').trim();
  if (stored) return stored;
  const name = input.business_name || '';
  for (const hint of NAME_HINTS) {
    if (hint.re.test(name)) return hint.niche;
  }
  return 'local clinic';
}

export function isAestheticsNiche(niche: string | null | undefined, businessName?: string | null): boolean {
  const s = `${niche || ''} ${businessName || ''}`.toLowerCase();
  return /med\s*spa|medspa|aesthetic|skin clinic|laser clinic|cosmetic clinic/.test(s);
}

export function isHighTicketNiche(niche: string | null | undefined, businessName?: string | null): boolean {
  const s = `${niche || ''} ${businessName || ''}`.toLowerCase();
  return /dentist|dental|orthodont|implant|veneer|invisalign|med\s*spa|medspa|aesthetic|hair transplant|physio|dermatolog|cosmetic|clinic|surgeon/.test(s);
}
