import { describe, expect, it } from 'vitest';
import {
  checkDishSafety,
  formatAllergenSourceMessage,
  mergeDietAndAllergens,
  normalizeAllergens,
} from '../src/domain/diet.js';
import { DomainError } from '../src/domain/errors.js';

describe('diet and allergen rules', () => {
  it('enforces the full diet matrix', () => {
    const vegNormal = { vegType: 'veg', jainFriendly: false, allergens: [] };
    const vegJain = { vegType: 'veg', jainFriendly: true, allergens: [] };
    const eggDish = { vegType: 'egg', jainFriendly: false, allergens: [] };
    const nonvegDish = { vegType: 'nonveg', jainFriendly: false, allergens: [] };

    expect(checkDishSafety(vegNormal, { diet: 'veg', allergens: [] }).safe).toBe(true);
    expect(checkDishSafety(eggDish, { diet: 'veg', allergens: [] }).safe).toBe(false);
    expect(checkDishSafety(nonvegDish, { diet: 'veg', allergens: [] }).safe).toBe(false);

    expect(checkDishSafety(vegJain, { diet: 'jain', allergens: [] }).safe).toBe(true);
    expect(checkDishSafety(vegNormal, { diet: 'jain', allergens: [] }).safe).toBe(false);
    expect(checkDishSafety(eggDish, { diet: 'jain', allergens: [] }).safe).toBe(false);

    expect(checkDishSafety(vegNormal, { diet: 'eggetarian', allergens: [] }).safe).toBe(true);
    expect(checkDishSafety(eggDish, { diet: 'eggetarian', allergens: [] }).safe).toBe(true);
    expect(checkDishSafety(nonvegDish, { diet: 'eggetarian', allergens: [] }).safe).toBe(false);

    expect(checkDishSafety(nonvegDish, { diet: 'nonveg', allergens: [] }).safe).toBe(true);
  });

  it('rejects veg_type=egg when user has an egg allergy even if allergens list is empty', () => {
    const eggDish = { vegType: 'egg', jainFriendly: false, allergens: [] };
    const res = checkDishSafety(eggDish, { diet: 'nonveg', allergens: ['egg'] });
    expect(res.safe).toBe(false);
    expect(res.allergenOk).toBe(false);
  });

  it('normalizes allergen aliases and throws VALIDATION_ERROR on unknown allergen', () => {
    expect(normalizeAllergens(['nuts'])).toEqual(['peanut', 'tree_nut']);
    expect(normalizeAllergens(['milk', 'doodh', 'lactose'])).toEqual(['dairy']);
    expect(normalizeAllergens(['wheat'])).toEqual(['gluten']);
    expect(normalizeAllergens(['moongphali'])).toEqual(['peanut']);
    expect(normalizeAllergens(['kaju', 'badam'])).toEqual(['tree_nut']);
    expect(normalizeAllergens(['anda'])).toEqual(['egg']);
    expect(normalizeAllergens(['prawn', 'seafood', 'shrimp'])).toEqual(['shellfish']);

    expect(() => normalizeAllergens(['cilantro'])).toThrowError(DomainError);
    try {
      normalizeAllergens(['cilantro']);
    } catch (e) {
      expect((e as DomainError).code).toBe('VALIDATION_ERROR');
    }
  });

  it('only tightens diet and unions allergens when merging profile and extras', () => {
    const merged = mergeDietAndAllergens(
      { diet: 'veg', allergens: ['peanut'] },
      { require_diet: 'nonveg', exclude_allergens: ['dairy'] },
    );
    expect(merged.diet).toBe('veg');
    expect(merged.allergens).toEqual(['dairy', 'peanut']);

    const stricter = mergeDietAndAllergens(
      { diet: 'veg', allergens: [] },
      { require_diet: 'jain' },
    );
    expect(stricter.diet).toBe('jain');
  });

  it('formats ALLERGEN_BLOCKED source clearly for profile, request, or both', () => {
    expect(formatAllergenSourceMessage(['peanut'], ['peanut'], [])).toBe(
      "Contains blocked allergen(s): peanut (from user's saved profile)",
    );
    expect(formatAllergenSourceMessage(['dairy'], [], ['dairy'])).toBe(
      'Contains blocked allergen(s): dairy (from this request)',
    );
    expect(formatAllergenSourceMessage(['soy'], ['soy'], ['soy'])).toBe(
      "Contains blocked allergen(s): soy (from user's saved profile and this request)",
    );
  });
});
