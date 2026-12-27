import { describe, expect, it } from 'vitest';
import {
  classifySpokenReplyDuringPreview,
  cleanTextForSpeech,
  normalizeVoiceTranscript,
} from '../../web/src/voice.js';

describe('hands-free voice confirmation and speech formatting', () => {
  it('accepts only the exact spoken phrase "confirm order" to confirm and "cancel" to cancel', () => {
    expect(normalizeVoiceTranscript('  Confirm Order! ')).toBe('confirm order');
    expect(classifySpokenReplyDuringPreview('confirm order')).toBe('confirm');
    expect(classifySpokenReplyDuringPreview('Confirm order.')).toBe('confirm');
    expect(classifySpokenReplyDuringPreview('CONFIRM ORDER!')).toBe('confirm');

    expect(classifySpokenReplyDuringPreview('cancel')).toBe('cancel');
    expect(classifySpokenReplyDuringPreview('Cancel!')).toBe('cancel');

    // Spoken "yes" and other casual approval phrases MUST NOT confirm a preview
    const blockedApprovals = [
      'yes',
      'Yes please',
      'y',
      'ok',
      'okay',
      'sure',
      'yep',
      'confirm',
      'place order',
      'place the order',
      'go ahead',
      'haan',
      'haan ji',
      'order kar do',
      'kar do',
      'yes confirm',
      'yes order it',
      'yes place the order',
      'theek hai',
    ];
    for (const phrase of blockedApprovals) {
      expect(
        classifySpokenReplyDuringPreview(phrase),
        `spoken "${phrase}" must not confirm`,
      ).toBe('ignore_approval');
    }

    // Normal non-approval requests still go through to chat
    expect(classifySpokenReplyDuringPreview('any other option')).toBe('other');
    expect(classifySpokenReplyDuringPreview('make it two')).toBe('other');
    expect(classifySpokenReplyDuringPreview('confirm order please')).toBe('other');
  });

  it('strips order IDs and symbols and tells voice users to say "confirm order"', () => {
    const orderReply =
      'Order placed! Order ID: 0a6efd43-1f72-485d-93bd-444867c8f40e. Total: **₹409**, ETA: 56 minutes.';
    const spokenOrder = cleanTextForSpeech(orderReply);
    expect(spokenOrder).not.toContain('0a6efd43');
    expect(spokenOrder).not.toContain('Order ID');
    expect(spokenOrder).not.toContain('**');
    expect(spokenOrder).not.toContain('₹');
    expect(spokenOrder).toContain('Rs 409');

    const previewReply =
      'Here is your preview:\n- **Items:** Chole Bhature x1 (Rs 184)\n- **Total:** Rs 184\n\nPlease reply **"yes"** to place the order.';
    const spokenPreview = cleanTextForSpeech(previewReply, {
      hasPendingPreview: true,
      isHighValue: true,
      stepNumber: 1,
    });
    expect(spokenPreview).not.toContain('**');
    expect(spokenPreview).not.toContain('reply "yes"');
    expect(spokenPreview).toContain('Step 1 of 2');
    expect(spokenPreview).toContain('Say confirm order to confirm, or cancel to cancel.');
  });
});
