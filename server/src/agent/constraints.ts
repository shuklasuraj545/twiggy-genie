import {
  ALLERGENS,
  normalizeAllergen,
  stricterDiet,
  type Allergen,
  type Diet,
} from '../domain/diet.js';
import type { StoredConstraints } from '../domain/confirmation.js';

export interface ExtractedConstraints {
  allergens: Allergen[];
  unsupportedAllergens: string[];
  diet?: Diet;
  max_total?: number;
  clear_max_total?: boolean;
  max_eta_minutes?: number;
  clear_max_eta?: boolean;
}

const KNOWN_ALLERGEN_TERMS = [
  ...ALLERGENS,
  'tree nut',
  'tree nuts',
  'nut',
  'nuts',
  'milk',
  'lactose',
  'doodh',
  'wheat',
  'moongphali',
  'kaju',
  'badam',
  'anda',
  'prawn',
  'prawns',
  'seafood',
  'shrimp',
  'eggs',
  'peanuts',
  'dairy',
  'gluten',
  'soy',
  'soya',
  'shellfish',
];

function mapKnownAllergenTerm(rawTerm: string): Allergen[] | null {
  const cleaned = rawTerm.trim().toLowerCase().replace(/s$/, '');
  const candidates = [rawTerm.trim().toLowerCase(), cleaned];
  for (const c of candidates) {
    try {
      return normalizeAllergen(c);
    } catch {
      // try singular/next candidate
    }
  }
  return null;
}

export function extractConstraints(message: string): ExtractedConstraints {
  const text = message.trim();
  const lower = text.toLowerCase();

  const allergens = new Set<Allergen>();
  const unsupportedSet = new Set<string>();

  // 1. Explicit "allergic to X" or "X allergy"
  const allergicToRegex = /\ballergic\s+to\s+([a-z][a-z\s_-]{1,30}?)(?=[.,;!?]|$|\band\b|\bbut\b|\bso\b)/gi;
  for (const match of text.matchAll(allergicToRegex)) {
    const raw = (match[1] ?? '').trim();
    if (!raw) continue;
    const mapped = mapKnownAllergenTerm(raw);
    if (mapped) {
      mapped.forEach((a) => allergens.add(a));
    } else {
      unsupportedSet.add(raw.toLowerCase());
    }
  }

  const xAllergyRegex = /\b([a-z][a-z_-]{1,20})\s+allergy\b/gi;
  for (const match of text.matchAll(xAllergyRegex)) {
    const raw = (match[1] ?? '').trim();
    if (!raw || raw.toLowerCase() === 'food') continue;
    const mapped = mapKnownAllergenTerm(raw);
    if (mapped) {
      mapped.forEach((a) => allergens.add(a));
    } else {
      unsupportedSet.add(raw.toLowerCase());
    }
  }

  // 2. Explicit negative forms for known allergens only:
  // "no X", "without X", "X-free", "X free", "X nahi", "X mat", "bina X"
  const escapedTerms = KNOWN_ALLERGEN_TERMS.map((t) =>
    t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  ).join('|');

  const negBefore = new RegExp(`\\b(?:no|without|bina)\\s+(${escapedTerms})\\b`, 'gi');
  for (const match of lower.matchAll(negBefore)) {
    const mapped = mapKnownAllergenTerm(match[1] ?? '');
    mapped?.forEach((a) => allergens.add(a));
  }

  const negAfter = new RegExp(
    `\\b(${escapedTerms})(?:\\s*-\\s*free|\\s+free|\\s+nahi|\\s+mat)\\b`,
    'gi',
  );
  for (const match of lower.matchAll(negAfter)) {
    const mapped = mapKnownAllergenTerm(match[1] ?? '');
    mapped?.forEach((a) => allergens.add(a));
  }

  // 3. Diet (whole words only, so "nonveg" does not match "veg")
  let diet: Diet | undefined;
  if (/\bjain\b/i.test(lower)) {
    diet = 'jain';
  } else if (/\b(?:vegetarian|veg\s+only|shakahari)\b/i.test(lower)) {
    diet = 'veg';
  }

  // 4. Max ETA: "in/within/under N minutes"
  let max_eta_minutes: number | undefined;
  let clear_max_eta = false;
  if (/\bany\s+time\b/i.test(lower)) {
    clear_max_eta = true;
  } else {
    const etaMatch = lower.match(
      /\b(?:in|within|under|below)\s+(\d{1,4})\s*(?:minutes?|mins?|min)\b/i,
    );
    if (etaMatch?.[1]) {
      const n = Number(etaMatch[1]);
      if (Number.isInteger(n) && n > 0) {
        max_eta_minutes = n;
      }
    }
  }

  // 5. Max total: explicit budget/limit changes, "under/below/within/up to [₹|Rs] N"
  // (never when negated, never when followed by time/quantity/address units).
  let max_total: number | undefined;
  let clear_max_total = false;
  const negatedAnyPrice = /\b(?:don'?t|do\s+not|never|not|no)\b[^.,;!?]{0,20}\bany\s+price\b/i.test(lower);
  const negatedBudgetChange =
    /\b(?:don'?t|do\s+not|dont|never|cannot|can'?t|shouldn'?t|won'?t)\b[^.,;!?]{0,30}\b(?:increase|exceed|raise|change|update|set|bump|lift|push|adjust|make)\b[^.,;!?]{0,30}\b(?:budget|limit|cap|max|price|total)\b/i.test(
      lower,
    );

  if (/\bany\s+price\b/i.test(lower) && !negatedAnyPrice) {
    clear_max_total = true;
  } else if (!negatedBudgetChange) {
    const notUnitSuffix =
      '(?!\\s*(?:minutes?|mins?|min|hours?|hrs?|hr|items?|plates?|portions?|people|pcs?|pieces?|km|m|road|rd|street|st|lane|avenue|ave|sector|floor|flat|apt)\\b)';

    const budgetVerbMatch = lower.match(
      new RegExp(
        `\\b(?:increase|exceed|raise|change|update|set|bump|lift|push|adjust)\\s+(?:the\\s+|my\\s+|our\\s+)?(?:price\\s+|max\\s+|order\\s+)?(?:budget|limit|cap|max\\s+total|max\\s+price)\\s+(?:to|at|is|=)\\s+(?:₹\\s*|rs\\.?\\s*)?(\\d{1,6})${notUnitSuffix}\\b`,
        'i',
      ),
    );
    const budgetNounMatch = lower.match(
      new RegExp(
        `\\b(?:my\\s+|new\\s+|the\\s+|max\\s+|price\\s+)?(?:budget|limit|cap)\\s+(?:is|to|of|=|:)\\s*(?:₹\\s*|rs\\.?\\s*)?(\\d{1,6})${notUnitSuffix}\\b`,
        'i',
      ),
    );
    const maxMatch = lower.match(
      new RegExp(
        `\\b(?:max(?:imum)?\\s+(?:total|price|budget|limit)|max)\\s*(?:is|to|=|:)?\\s*(?:₹\\s*|rs\\.?\\s*)?(\\d{1,6})${notUnitSuffix}\\b`,
        'i',
      ),
    );
    const priceBefore = lower.match(
      new RegExp(
        `\\b(?:under|below|within|up\\s+to|upto)\\s+(?:₹\\s*|rs\\.?\\s*)?(\\d{1,6})${notUnitSuffix}\\b`,
        'i',
      ),
    );
    const priceHindi = lower.match(
      /(?:₹\s*|rs\.?\s*)?(\d{1,6})\s*(?:ke\s+andar|tak)\b/i,
    );
    const rawNum =
      budgetVerbMatch?.[1] ??
      budgetNounMatch?.[1] ??
      maxMatch?.[1] ??
      priceBefore?.[1] ??
      priceHindi?.[1];
    if (rawNum) {
      const n = Number(rawNum);
      if (Number.isInteger(n) && n > 0) {
        max_total = n;
      }
    }
  }

  return {
    allergens: [...allergens].sort(),
    unsupportedAllergens: [...unsupportedSet],
    diet,
    max_total,
    clear_max_total,
    max_eta_minutes,
    clear_max_eta,
  };
}

export function isPriceLimitOnlyMessage(
  message: string,
  extracted: ExtractedConstraints,
): boolean {
  if (extracted.max_total === undefined && !extracted.clear_max_total) {
    return false;
  }
  if (
    extracted.allergens.length > 0 ||
    extracted.unsupportedAllergens.length > 0 ||
    extracted.diet !== undefined ||
    extracted.max_eta_minutes !== undefined ||
    extracted.clear_max_eta
  ) {
    return false;
  }
  const trimmed = message.trim().toLowerCase();
  if (
    /\b(?:order|add|remove|delete|swap|switch|replace|search|find|show|give|get|want|need|compare|cancel|menu|biryani|paneer|chicken|dal|rice|noodles|pizza|burger|curry|thali|dessert|dosa|idli|spicy|mild|less\s+spicy|light)\b/i.test(
      trimmed,
    )
  ) {
    return false;
  }
  return true;
}

export function mergeConversationConstraints(
  existing: StoredConstraints,
  extracted: ExtractedConstraints,
): { next: StoredConstraints; limitChanged: boolean } {
  const allergenSet = new Set<string>(existing.exclude_allergens ?? []);
  for (const a of extracted.allergens) {
    allergenSet.add(a);
  }

  let require_diet = existing.require_diet;
  if (extracted.diet) {
    require_diet = require_diet ? stricterDiet(require_diet, extracted.diet) : extracted.diet;
  }

  let max_total = existing.max_total;
  let limitChanged = false;
  if (extracted.clear_max_total) {
    if (max_total !== undefined) limitChanged = true;
    max_total = undefined;
  } else if (extracted.max_total !== undefined) {
    if (max_total !== extracted.max_total) limitChanged = true;
    max_total = extracted.max_total;
  }

  let max_eta_minutes = existing.max_eta_minutes;
  if (extracted.clear_max_eta) {
    if (max_eta_minutes !== undefined) limitChanged = true;
    max_eta_minutes = undefined;
  } else if (extracted.max_eta_minutes !== undefined) {
    if (max_eta_minutes !== extracted.max_eta_minutes) limitChanged = true;
    max_eta_minutes = extracted.max_eta_minutes;
  }

  const next: StoredConstraints = {
    ...(allergenSet.size > 0 ? { exclude_allergens: [...allergenSet].sort() } : {}),
    ...(require_diet ? { require_diet } : {}),
    ...(max_total !== undefined ? { max_total } : {}),
    ...(max_eta_minutes !== undefined ? { max_eta_minutes } : {}),
    ...(existing.awaiting_confirmation_id
      ? { awaiting_confirmation_id: existing.awaiting_confirmation_id }
      : {}),
    ...(existing.pending_swap ? { pending_swap: existing.pending_swap } : {}),
    ...(existing.pending_quantity !== undefined
      ? { pending_quantity: existing.pending_quantity }
      : {}),
  };

  return { next, limitChanged };
}

export function clearPriceAndEtaAfterOrder(existing: StoredConstraints): StoredConstraints {
  return {
    ...(existing.exclude_allergens?.length
      ? { exclude_allergens: existing.exclude_allergens }
      : {}),
    ...(existing.require_diet ? { require_diet: existing.require_diet } : {}),
  };
}
