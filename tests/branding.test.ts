import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BrandLogo } from '../src/components/ui/BrandLogo';
import { t, type LanguageCode } from '../src/lib/i18n';
import { formatRestaurantTypeLabel } from '../src/lib/vegetarian';

describe('EasyDine branding', () => {
  it('renders the neutral English slogan in both logo variants', () => {
    for (const variant of ['full', 'mark'] as const) {
      const html = renderToStaticMarkup(createElement(BrandLogo, { variant }));
      expect(html).toContain('Smart Dining, Made Simple.');
      expect(html).not.toMatch(/pure veg|vegetarian/i);
    }
  });

  it('provides localized slogans for the customer interface', () => {
    for (const language of ['en', 'gu', 'hi'] as LanguageCode[]) {
      const slogan = t(language, 'diningTagline');
      expect(slogan).toBeTruthy();
      expect(renderToStaticMarkup(createElement(BrandLogo, { language }))).toContain(slogan);
    }
  });

  it('keeps explicit dietary labels and uses a neutral fallback', () => {
    expect(formatRestaurantTypeLabel('PURE_VEG')).toBe('Pure Veg Restaurant');
    expect(formatRestaurantTypeLabel('NON_VEG')).toBe('Non-Vegetarian Restaurant');
    expect(formatRestaurantTypeLabel('MIXED')).toBe('Mixed Menu Restaurant');
    expect(formatRestaurantTypeLabel()).toBe('Restaurant');
    expect(formatRestaurantTypeLabel('UNKNOWN')).toBe('Restaurant');
  });
});
