import fs from 'fs';
import path from 'path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeatureLocked } from '../src/components/ui/FeatureLocked';
import { apiFetch } from '../src/lib/api';
import { TRANSLATIONS, t, type LanguageCode } from '../src/lib/i18n';
import {
  classifySubscriptionError,
  resolveFeatureName,
} from '../src/lib/subscription-restrictions';

describe('FeatureLocked role-based UI and translations', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders owner upgrade prompt with dynamic feature name and support action', () => {
    const html = renderToStaticMarkup(
      createElement(FeatureLocked, {
        feature: 'inventory_enabled',
        role: 'OWNER',
        lang: 'en',
        onUpgrade: () => undefined,
        onContactSupport: () => undefined,
      })
    );

    expect(html).toContain('Unlock This Feature');
    expect(html).toContain(
      'Inventory &amp; Recipe Management is not included in your current subscription plan. Upgrade your plan to unlock this feature and enjoy more with SoftDine.'
    );
    expect(html).toContain('View Plans &amp; Upgrade');
    expect(html).toContain('Need help?');
    expect(html).toContain('Contact SoftDine Support.');
    expect(html).not.toMatch(/SoftDine admin/i);
  });

  it('renders staff restriction notice without upgrade CTA, pricing, or billing details', () => {
    for (const role of ['MANAGER', 'CASHIER', 'WAITER', 'KITCHEN_STAFF'] as const) {
      const html = renderToStaticMarkup(
        createElement(FeatureLocked, {
          feature: 'INVENTORY_MANAGEMENT',
          role,
          lang: 'en',
          onUpgrade: () => undefined,
        })
      );
      expect(html).toContain('Feature Currently Unavailable');
      expect(html).toContain(
        'This feature is not included in your restaurant&#x27;s current subscription plan. Please contact your restaurant owner to enable this feature.'
      );
      expect(html).not.toContain('View Plans');
      expect(html).not.toContain('Upgrade');
      expect(html).not.toContain('Contact SoftDine Support');
    }
  });

  it('renders customer-safe notice without subscription, plan, or upgrade details', () => {
    const html = renderToStaticMarkup(
      createElement(FeatureLocked, {
        feature: 'CUSTOMER_GAMES',
        role: 'CUSTOMER',
        lang: 'en',
        onBackToMenu: () => undefined,
        onUpgrade: () => undefined,
      })
    );

    expect(html).toContain('Feature Currently Unavailable');
    expect(html).toContain('This feature is currently unavailable at this restaurant.');
    expect(html).toContain('Back to Menu');
    expect(html).not.toMatch(/subscription|upgrade|plan|SoftDine Support|restaurant owner/i);
  });

  it('supports all required features dynamically across English, Gujarati, and Hindi without untranslated keys', () => {
    const features = [
      'CUSTOMER_GAMES',
      'MULTIPLAYER_GAMES',
      'SPIN_WIN',
      'INVENTORY_MANAGEMENT',
      'MULTI_STATION_KDS',
      'CUSTOM_BRANDING',
      'ADVANCED_ANALYTICS',
      'WHATSAPP_NOTIFICATIONS',
    ] as const;

    for (const lang of ['en', 'gu', 'hi'] as LanguageCode[]) {
      for (const feature of features) {
        const name = resolveFeatureName(feature, lang);
        expect(name).toBeTruthy();
        expect(name).not.toContain('featureName');
        const ownerHtml = renderToStaticMarkup(
          createElement(FeatureLocked, { feature, role: 'OWNER', lang, onUpgrade: () => undefined })
        );
        expect(ownerHtml).toContain(t(lang, 'featureLockedOwnerTitle').replace(/&/g, '&amp;'));
        expect(ownerHtml).toContain(t(lang, 'featureLockedUpgradeBtn').replace(/&/g, '&amp;'));
        expect(ownerHtml).not.toContain('{featureName}');
        expect(ownerHtml).not.toContain('featureLocked');

        const staffHtml = renderToStaticMarkup(
          createElement(FeatureLocked, { feature, role: 'MANAGER', lang })
        );
        expect(staffHtml).toContain(t(lang, 'featureLockedStaffTitle'));

        const customerHtml = renderToStaticMarkup(
          createElement(FeatureLocked, { feature, role: 'CUSTOMER', lang, onBackToMenu: () => undefined })
        );
        expect(customerHtml).toContain(t(lang, 'featureLockedCustomerTitle'));
        expect(customerHtml).toContain(t(lang, 'featureLockedBackToMenu'));
      }
    }

    const enKeys = Object.keys(TRANSLATIONS.en);
    for (const lang of ['gu', 'hi'] as LanguageCode[]) {
      expect(Object.keys(TRANSLATIONS[lang])).toEqual(enKeys);
    }

    expect(resolveFeatureName('smart_table_insights', 'en')).toBe('Smart Table Insights');
  });

  it('distinguishes subscription feature locks from limits, expired subscriptions, permissions, auth, network, and server errors', () => {
    expect(
      classifySubscriptionError({
        status: 403,
        code: 'PLAN_FEATURE_LOCKED',
        feature: 'INVENTORY_MANAGEMENT',
        featureName: 'Inventory & Recipe Management',
        message: 'locked',
      })
    ).toMatchObject({ kind: 'FEATURE_LOCKED', featureName: 'Inventory & Recipe Management' });

    expect(
      classifySubscriptionError({
        status: 403,
        code: 'PLAN_LIMIT_REACHED',
        message: 'Table limit reached',
      })
    ).toMatchObject({ kind: 'LIMIT_REACHED' });

    expect(
      classifySubscriptionError({
        status: 403,
        code: 'SUBSCRIPTION_EXPIRED',
        message: 'Expired',
      })
    ).toMatchObject({ kind: 'SUBSCRIPTION_EXPIRED' });

    expect(
      classifySubscriptionError({
        status: 403,
        code: 'SUBSCRIPTION_SUSPENDED',
        message: 'Suspended',
      })
    ).toMatchObject({ kind: 'SUBSCRIPTION_SUSPENDED' });

    expect(classifySubscriptionError({ status: 403, message: 'Forbidden' })).toMatchObject({
      kind: 'PERMISSION_DENIED',
    });
    expect(classifySubscriptionError({ status: 401, message: 'Unauthorized' })).toMatchObject({
      kind: 'UNAUTHENTICATED',
    });
    expect(classifySubscriptionError(new TypeError('Failed to fetch'))).toMatchObject({
      kind: 'NETWORK_ERROR',
    });
    expect(classifySubscriptionError({ status: 500, message: 'Internal error' })).toMatchObject({
      kind: 'SERVER_ERROR',
    });
  });

  it('preserves feature lock metadata in apiFetch error responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: 'Customer Games is not included in your current subscription plan.',
            code: 'PLAN_FEATURE_LOCKED',
            feature: 'CUSTOMER_GAMES',
            featureName: 'Customer Games',
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );

    await expect(apiFetch('/api/owner/games')).rejects.toMatchObject({
      status: 403,
      code: 'PLAN_FEATURE_LOCKED',
      feature: 'CUSTOMER_GAMES',
      featureName: 'Customer Games',
    });
  });

  it('removes legacy SoftDine admin restriction phrasing from source files', () => {
    const filesToCheck = [
      'server/services/plan-entitlements.ts',
      'server/routes/games.routes.ts',
      'server/routes/owner.routes.ts',
      'src/pages/OwnerDashboard.tsx',
      'src/pages/ManagerDashboard.tsx',
      'src/lib/use-dashboard-actions.ts',
      'src/components/ui/FeatureLocked.tsx',
    ];
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(content).not.toMatch(/SoftDine admin/i);
      expect(content).not.toMatch(/Feature unavailable on your plan/i);
    }
  });
});
