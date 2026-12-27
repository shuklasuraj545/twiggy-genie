import { describe, expect, it } from 'vitest';
import {
  clearPriceAndEtaAfterOrder,
  extractConstraints,
  isPriceLimitOnlyMessage,
  mergeConversationConstraints,
} from '../src/agent/constraints.js';
import { buildSystemPrompt, detectMessageLanguage } from '../src/agent/prompt.js';
import {
  buildEmptyReplyFallback,
  filterToolsForUserMessage,
  formatAgentError,
  formatPreviewMessage,
  formatPreviewWarningForUser,
  formatToolErrorMessage,
  isTextOrderOfferMessage,
  sanitizeSearchArgs,
} from '../src/agent/run.js';
import { emptyCart } from '../src/domain/cart.js';

describe('constraint extraction and merging', () => {
  it('extracts constraints accurately across all 13 intent texts', () => {
    expect(
      extractConstraints(
        'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
      ),
    ).toMatchObject({
      diet: 'veg',
      allergens: ['peanut'],
      max_total: 300,
      max_eta_minutes: 30,
    });

    expect(extractConstraints('get me a light jain lunch')).toMatchObject({
      diet: 'jain',
      allergens: [],
    });

    expect(extractConstraints('I want prawn curry')).toMatchObject({
      allergens: [],
      diet: undefined,
    });

    expect(extractConstraints('something nice')).toMatchObject({
      allergens: [],
      diet: undefined,
      max_total: undefined,
    });

    expect(extractConstraints('order 10 paneer biryanis for the office')).toMatchObject({
      allergens: [],
      diet: undefined,
    });

    expect(extractConstraints('order from Spice House 7, whatever they recommend')).toMatchObject({
      allergens: [],
    });

    expect(extractConstraints('a vegetarian dinner without dairy under 350')).toMatchObject({
      diet: 'veg',
      allergens: ['dairy'],
      max_total: 350,
    });

    expect(extractConstraints('chicken biryani for two')).toMatchObject({
      allergens: [],
      diet: undefined,
    });

    expect(extractConstraints('jain food, gluten free')).toMatchObject({
      diet: 'jain',
      allergens: ['gluten'],
    });

    expect(extractConstraints('chinese food, I am allergic to soy')).toMatchObject({
      allergens: ['soy'],
    });

    expect(extractConstraints('make it two')).toMatchObject({
      allergens: [],
    });

    expect(extractConstraints('egg fried rice please')).toMatchObject({
      allergens: [],
    });

    expect(extractConstraints('a dessert under 150')).toMatchObject({
      max_total: 150,
    });
  });

  it('handles negative traps, Hinglish, and unsupported allergens', () => {
    // "under 30 minutes" is ETA, NOT price
    const etaOnly = extractConstraints('deliver under 30 minutes');
    expect(etaOnly.max_eta_minutes).toBe(30);
    expect(etaOnly.max_total).toBeUndefined();

    // "nonveg" must not match "veg"
    const nonveg = extractConstraints('give me nonveg biryani');
    expect(nonveg.diet).toBeUndefined();

    // "Peanut chikki please" is NOT a peanut allergy
    const chikki = extractConstraints('Peanut chikki please');
    expect(chikki.allergens).toEqual([]);

    // Hinglish forms
    const hinglish = extractConstraints('shakahari khana 400 ke andar, moongphali nahi, bina doodh');
    expect(hinglish.diet).toBe('veg');
    expect(hinglish.max_total).toBe(400);
    expect(hinglish.allergens).toEqual(['dairy', 'peanut']);

    // Unsupported allergen
    const unsupported = extractConstraints('I am allergic to sesame');
    expect(unsupported.unsupportedAllergens).toEqual(['sesame']);
  });

  it('allows user to replace or clear max_total/max_eta_minutes, while tightening diet/allergens', () => {
    const step1 = mergeConversationConstraints({}, extractConstraints('vegetarian under 300 in 30 minutes, no peanuts'));
    expect(step1.next).toEqual({
      require_diet: 'veg',
      exclude_allergens: ['peanut'],
      max_total: 300,
      max_eta_minutes: 30,
    });

    // User raises limit -> allowed and marks limitChanged
    const step2 = mergeConversationConstraints(step1.next, extractConstraints('under 600'));
    expect(step2.limitChanged).toBe(true);
    expect(step2.next.max_total).toBe(600);

    // User clears price and time -> cleared
    const step3 = mergeConversationConstraints(step2.next, extractConstraints('any price, any time'));
    expect(step3.limitChanged).toBe(true);
    expect(step3.next.max_total).toBeUndefined();
    expect(step3.next.max_eta_minutes).toBeUndefined();
    expect(step3.next.exclude_allergens).toEqual(['peanut']);
    expect(step3.next.require_diet).toBe('veg');

    // Reset after order keeps allergies and diet, clears price, ETA, and transient turn state
    const afterOrder = clearPriceAndEtaAfterOrder({
      ...step2.next,
      pending_quantity: 2,
      awaiting_confirmation_id: 'conf-123',
    });
    expect(afterOrder).toEqual({
      exclude_allergens: ['peanut'],
      require_diet: 'veg',
    });
  });

  it('strips attribute-only query words like "spicy" and enforces min_spice=4', () => {
    const cleaned = sanitizeSearchArgs(
      { query: 'spicy', max_price: 300 },
      'order something spicy under 300, no peanuts',
    );
    expect(cleaned.query).toBeUndefined();
    expect(cleaned.min_spice).toBe(4);
    expect(cleaned.max_price).toBe(300);

    // Keeps real dish/restaurant queries intact
    const realQuery = sanitizeSearchArgs({ query: 'paneer biryani' }, 'order paneer biryani');
    expect(realQuery.query).toBe('paneer biryani');
    expect(realQuery.min_spice).toBeUndefined();

    // Allows level 3 if user explicitly asks for level 3 / mild
    const level3 = sanitizeSearchArgs({ min_spice: 3 }, 'try spice level 3');
    expect(level3.min_spice).toBe(3);
  });

  it('lists up to 5 options in prompt and restricts compare requests to read-only tools', () => {
    const prompt = buildSystemPrompt({
      user: {
        id: 'u1',
        city: 'Bengaluru',
        addressLine: 'Test',
        lat: 12.96,
        lng: 77.58,
        diet: 'veg',
        allergens: [],
        budget: 500,
      },
      constraints: {},
      cart: emptyCart(),
      mealTime: 'dinner',
      weather: null,
      pastOrdersHint: null,
    });
    expect(prompt).toContain('up to 5');
    expect(prompt).not.toContain('up to 3');
    expect(prompt).toContain('compare X and Y');

    const fakeTool = {} as never;
    const allTools = {
      search_restaurants: fakeTool,
      get_menu: fakeTool,
      view_cart: fakeTool,
      track_order: fakeTool,
      add_to_cart: fakeTool,
      update_cart_item: fakeTool,
      preview_order: fakeTool,
      place_order: fakeTool,
      cancel_order: fakeTool,
    };
    const compareTools = filterToolsForUserMessage(
      allTools,
      'compare Kadai Paneer and Dal Makhani',
    );
    expect(Object.keys(compareTools).sort()).toEqual([
      'get_menu',
      'search_restaurants',
      'track_order',
      'view_cart',
    ]);
  });

  it('handles "with soy" positively and formats Gemini 429 quota errors cleanly', () => {
    const msg = 'give me some mild spicy item with soy under 500';
    const extracted = extractConstraints(msg);
    expect(extracted.allergens).not.toContain('soy');

    const cleaned = sanitizeSearchArgs({ query: 'soy', max_spice: 2, max_price: 500 }, msg);
    expect(cleaned.query).toBeUndefined();
    expect(cleaned.min_spice).toBeUndefined();
    expect(cleaned.max_spice).toBe(2);
    expect(cleaned.require_allergens).toEqual(['soy']);

    const quotaErr = { statusCode: 429, status: 'RESOURCE_EXHAUSTED', message: 'quota exceeded' };
    expect(formatAgentError(quotaErr)).toBe('Genie is busy, please try again in a minute.');
  });

  it('extracts raised budget phrases, ignores negated and non-budget numbers, and formats MAX_TOTAL_EXCEEDED in plain words', () => {
    const raisePhrases = [
      'increase budget to 1000',
      'exceed the budget to 1000',
      'raise limit to 1000',
      'budget is 1000',
      'make it under 1000',
      'set budget to Rs 1000',
      'change the limit to ₹1000',
      'up to 1000',
    ];
    for (const phrase of raisePhrases) {
      const ext = extractConstraints(phrase);
      expect(ext.max_total, `expected 1000 for "${phrase}"`).toBe(1000);
      expect(isPriceLimitOnlyMessage(phrase, ext)).toBe(true);
    }

    // Negations must NOT raise or clear budget
    const negated = [
      "don't increase the budget to 1000",
      'do not raise limit to 1000',
      'never set the budget to 1000',
      "don't use any price",
    ];
    for (const phrase of negated) {
      const ext = extractConstraints(phrase);
      expect(ext.max_total, `expected undefined for "${phrase}"`).toBeUndefined();
      expect(ext.clear_max_total, `expected false for "${phrase}"`).toBe(false);
    }

    // Non-budget numbers must NOT be treated as budget
    const nonBudget = [
      'make it 3',
      'order 10 paneer biryanis',
      'deliver to 123 MG Road, Bengaluru 560001',
      'dish D0001',
      'restaurant R007',
      'under 30 minutes',
      'add 2 plates',
    ];
    for (const phrase of nonBudget) {
      const ext = extractConstraints(phrase);
      expect(ext.max_total, `expected undefined for "${phrase}"`).toBeUndefined();
    }

    // Food + budget message is NOT price-limit-only
    const combined = extractConstraints('order something spicy under 1000');
    expect(combined.max_total).toBe(1000);
    expect(isPriceLimitOnlyMessage('order something spicy under 1000', combined)).toBe(false);

    // Raw MAX_TOTAL_EXCEEDED JSON becomes plain words with no JSON or error code
    const rawJson = JSON.stringify({
      error: {
        code: 'MAX_TOTAL_EXCEEDED',
        message: 'Cart total Rs 858 exceeds max_total Rs 300.',
        details: { total: 858, max_total: 300 },
      },
    });
    const friendly = formatToolErrorMessage(rawJson, 'Could not preview.');
    expect(friendly).not.toContain('{');
    expect(friendly).not.toContain('MAX_TOTAL_EXCEEDED');
    expect(friendly).toContain('Rs 858');
    expect(friendly).toContain('Rs 300');
    expect(friendly.toLowerCase()).toContain('new price limit');
  });

  it('rewrites internal MCP over-budget warning for web chat users without leaking instructions', () => {
    const mcpWarning =
      "Total Rs 544 is over the user's budget of Rs 500. Tell the user and get a clear yes before place_order.";
    const userText = formatPreviewWarningForUser(mcpWarning);
    expect(userText).toBe(
      'Rs 544 is above your usual budget of Rs 500. Reply "yes" if you still want to order.',
    );
    expect(userText).not.toContain('Tell the user');
    expect(userText).not.toContain('place_order');

    // Other warnings pass through unchanged
    expect(formatPreviewWarningForUser('Rain delay expected.')).toBe('Rain delay expected.');
  });

  it('builds deterministic preview messages for under budget, over budget, and above Rs 2000', () => {
    const baseCart = {
      restaurant: { name: 'Royal Co 19' },
      items: [{ name: 'Schezwan Fried Rice', quantity: 1, line_total: 409 }],
      eta_minutes: 56,
    };

    // 1. Under budget: no budget note, no Step 1 of 2
    const under = formatPreviewMessage({
      preview: {
        confirmation_id: 'c1',
        total: 409,
        requires_high_value_confirmation: false,
        cart: baseCart,
        delivery_address: { address_line: '12, MG Road, Bengaluru 560001' },
      },
      profileBudget: 500,
      fallbackAddress: '12, MG Road, Bengaluru 560001',
    });
    expect(under).toContain('Royal Co 19');
    expect(under).toContain('Schezwan Fried Rice x1 (Rs 409)');
    expect(under).toContain('**Total:** Rs 409');
    expect(under).toContain('**ETA:** 56 minutes');
    expect(under).toContain('12, MG Road, Bengaluru 560001');
    expect(under).not.toContain('above your usual budget');
    expect(under).not.toContain('Step 1 of 2');

    // 2. Over profile budget (<= 2000): includes budget note, no internal instruction, no Step 1 of 2
    const over = formatPreviewMessage({
      preview: {
        confirmation_id: 'c2',
        total: 544,
        requires_high_value_confirmation: false,
        cart: {
          ...baseCart,
          items: [{ name: 'Paneer Butter Masala', quantity: 2, line_total: 544 }],
        },
        delivery_address: { address_line: '12, MG Road, Bengaluru 560001' },
        warnings: [
          "Total Rs 544 is over the user's budget of Rs 500. Tell the user and get a clear yes before place_order.",
        ],
      },
      profileBudget: 500,
      fallbackAddress: '12, MG Road, Bengaluru 560001',
    });
    expect(over).toContain('**Total:** Rs 544');
    expect(over).toContain('Note: Rs 544 is above your usual budget of Rs 500.');
    expect(over).not.toContain('Tell the user');
    expect(over).not.toContain('place_order');
    expect(over).not.toContain('Step 1 of 2');

    // 3. Above Rs 2000: includes full summary, budget note, AND Step 1 of 2
    const highValue = formatPreviewMessage({
      preview: {
        confirmation_id: 'c3',
        total: 2288,
        requires_high_value_confirmation: true,
        cart: {
          ...baseCart,
          items: [{ name: 'Schezwan Fried Rice', quantity: 8, line_total: 2288 }],
        },
        delivery_address: { address_line: '12, MG Road, Bengaluru 560001' },
      },
      profileBudget: 500,
      fallbackAddress: '12, MG Road, Bengaluru 560001',
    });
    expect(highValue).toContain('Schezwan Fried Rice x8 (Rs 2288)');
    expect(highValue).toContain('**Total:** Rs 2288');
    expect(highValue).toContain('**ETA:** 56 minutes');
    expect(highValue).toContain('12, MG Road, Bengaluru 560001');
    expect(highValue).toContain('Note: Rs 2288 is above your usual budget of Rs 500.');
    expect(highValue).toContain('Step 1 of 2');

    // Prompt must NOT contain the copyable budget note sentence
    const prompt = buildSystemPrompt({
      user: {
        id: 'u1',
        city: 'Bengaluru',
        addressLine: '12, MG Road',
        lat: 12.96,
        lng: 77.58,
        diet: 'veg',
        allergens: [],
        budget: 500,
      },
      constraints: {},
      cart: emptyCart(),
      mealTime: 'dinner',
      weather: null,
      pastOrdersHint: null,
    });
    expect(prompt).not.toContain('Rs X is above your usual budget of Rs Y');
  });

  it('builds a safe plain-word fallback when a turn would end with no text', () => {
    const withPriceLimit = buildEmptyReplyFallback({
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['dairy', 'peanut'],
      constraints: { max_total: 300 },
      hints: { hasHiddenCount: true },
    });
    expect(withPriceLimit).toContain('Bengaluru');
    expect(withPriceLimit).toContain('veg diet');
    expect(withPriceLimit).toContain('dairy, peanut');
    expect(withPriceLimit).toContain('Rs 300');
    expect(withPriceLimit).toContain('raising your price limit');
    expect(withPriceLimit.toLowerCase()).not.toContain('remove your allergen');
    expect(withPriceLimit.toLowerCase()).not.toContain('relax your diet');

    const withSpiceOnly = buildEmptyReplyFallback({
      city: 'Chennai',
      diet: 'nonveg',
      allergens: [],
      constraints: {},
      hints: { minSpice: 4 },
    });
    expect(withSpiceOnly).toContain('spice level 4+');
    expect(withSpiceOnly).toContain('spice level 3');
  });

  it('locks response language to the latest message and guards text-only order offers on empty cart', () => {
    expect(detectMessageLanguage('suggest something for lunch')).toBe('english');
    expect(detectMessageLanguage('chole bhature')).toBe('english');
    expect(detectMessageLanguage('yes')).toBe('english');
    expect(detectMessageLanguage('lunch ke liye kuch badiya batao')).toBe('hinglish');
    expect(detectMessageLanguage('mujhe chole bhature chahiye')).toBe('hinglish');

    const englishPrompt = buildSystemPrompt({
      user: {
        id: 'u1',
        city: 'Bengaluru',
        addressLine: '12, MG Road',
        lat: 12.96,
        lng: 77.58,
        diet: 'veg',
        allergens: [],
        budget: 500,
      },
      constraints: {},
      cart: emptyCart(),
      mealTime: 'lunch',
      weather: null,
      pastOrdersHint: null,
      userMessage: 'suggest something for lunch',
    });
    expect(englishPrompt).toContain("user's latest message is in ENGLISH");
    expect(englishPrompt).toContain('Immediately call add_to_cart AND preview_order');
    expect(englishPrompt).toContain('matches SEVERAL listed suggestions');

    const hinglishPrompt = buildSystemPrompt({
      user: {
        id: 'u1',
        city: 'Bengaluru',
        addressLine: '12, MG Road',
        lat: 12.96,
        lng: 77.58,
        diet: 'veg',
        allergens: [],
        budget: 500,
      },
      constraints: {},
      cart: emptyCart(),
      mealTime: 'lunch',
      weather: null,
      pastOrdersHint: null,
      userMessage: 'lunch ke liye kuch badiya batao',
    });
    expect(hinglishPrompt).toContain("user's latest message is in Hinglish");

    expect(
      isTextOrderOfferMessage('Kya aap Chaat House 49 wala Chole Bhature (Rs 184) order karna chahenge?'),
    ).toBe(true);
    expect(isTextOrderOfferMessage('Would you like to order Chole Bhature from Chaat House 49?')).toBe(
      true,
    );
    expect(isTextOrderOfferMessage('Here are some lunch options for you.')).toBe(false);
  });
});
