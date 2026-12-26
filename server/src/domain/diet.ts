import { DomainError } from './errors.js';

export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
export type Diet = (typeof DIETS)[number];

export const ALLERGENS = [
  'dairy',
  'gluten',
  'soy',
  'peanut',
  'tree_nut',
  'egg',
  'shellfish',
] as const;
export type Allergen = (typeof ALLERGENS)[number];

const ALLERGEN_SET = new Set<string>(ALLERGENS);

const ALLERGEN_ALIASES: Record<string, Allergen[]> = {
  nut: ['peanut', 'tree_nut'],
  nuts: ['peanut', 'tree_nut'],
  milk: ['dairy'],
  lactose: ['dairy'],
  doodh: ['dairy'],
  wheat: ['gluten'],
  moongphali: ['peanut'],
  kaju: ['tree_nut'],
  badam: ['tree_nut'],
  anda: ['egg'],
  prawn: ['shellfish'],
  seafood: ['shellfish'],
  shrimp: ['shellfish'],
};

// Higher rank = stricter diet.
const DIET_STRICTNESS: Record<Diet, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

export function normalizeAllergen(input: string): Allergen[] {
  const key = input.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (ALLERGEN_SET.has(key)) {
    return [key as Allergen];
  }
  const alias = ALLERGEN_ALIASES[key];
  if (alias) {
    return alias;
  }
  throw new DomainError('VALIDATION_ERROR', `Unknown allergen: "${input}"`, { allergen: input });
}

export function normalizeAllergens(inputs: readonly string[]): Allergen[] {
  const result = new Set<Allergen>();
  for (const item of inputs) {
    for (const mapped of normalizeAllergen(item)) {
      result.add(mapped);
    }
  }
  return [...result].sort();
}

export function stricterDiet(a: Diet, b?: Diet): Diet {
  if (!b) return a;
  return DIET_STRICTNESS[b] > DIET_STRICTNESS[a] ? b : a;
}

export interface EffectiveConstraints {
  diet: Diet;
  allergens: Allergen[];
}

export function mergeDietAndAllergens(
  profile: { diet: Diet; allergens: readonly string[] },
  extras?: { require_diet?: Diet; exclude_allergens?: readonly string[] },
): EffectiveConstraints {
  const diet = stricterDiet(profile.diet, extras?.require_diet);
  const allergens = normalizeAllergens([
    ...profile.allergens,
    ...(extras?.exclude_allergens ?? []),
  ]);
  return { diet, allergens };
}

export interface DishSafetyCheck {
  safe: boolean;
  dietOk: boolean;
  allergenOk: boolean;
  matchedAllergens: string[];
  blockedReasons: string[];
}

export function formatAllergenSourceMessage(
  matchedAllergens: readonly string[],
  profileAllergens: readonly string[],
  requestAllergens?: readonly string[],
): string {
  const profileSet = new Set<string>(normalizeAllergens(profileAllergens));
  const requestSet = new Set<string>(normalizeAllergens(requestAllergens ?? []));

  const parts = matchedAllergens.map((a) => {
    const inProfile = profileSet.has(a);
    const inRequest = requestSet.has(a);
    if (inProfile && inRequest) return `${a} (from user's saved profile and this request)`;
    if (inProfile) return `${a} (from user's saved profile)`;
    if (inRequest) return `${a} (from this request)`;
    return a;
  });

  return `Contains blocked allergen(s): ${parts.join(', ')}`;
}

export function checkDishSafety(
  dish: { vegType: string; jainFriendly: boolean; allergens: readonly string[] },
  constraints: EffectiveConstraints,
): DishSafetyCheck {
  const blockedReasons: string[] = [];
  let dietOk = true;

  switch (constraints.diet) {
    case 'veg':
      if (dish.vegType !== 'veg') {
        dietOk = false;
        blockedReasons.push(`Requires veg diet (dish is ${dish.vegType})`);
      }
      break;
    case 'jain':
      if (dish.vegType !== 'veg' || !dish.jainFriendly) {
        dietOk = false;
        blockedReasons.push('Requires jain-friendly veg dish');
      }
      break;
    case 'eggetarian':
      if (dish.vegType !== 'veg' && dish.vegType !== 'egg') {
        dietOk = false;
        blockedReasons.push(`Requires eggetarian diet (dish is ${dish.vegType})`);
      }
      break;
    case 'nonveg':
      break;
  }

  const blockedSet = new Set<string>(constraints.allergens);
  const matchedAllergens = dish.allergens.filter((a) => blockedSet.has(a));
  if (blockedSet.has('egg') && dish.vegType === 'egg' && !matchedAllergens.includes('egg')) {
    matchedAllergens.push('egg');
  }

  const allergenOk = matchedAllergens.length === 0;
  if (!allergenOk) {
    blockedReasons.push(`Contains blocked allergen(s): ${matchedAllergens.join(', ')}`);
  }

  return {
    safe: dietOk && allergenOk,
    dietOk,
    allergenOk,
    matchedAllergens,
    blockedReasons,
  };
}
