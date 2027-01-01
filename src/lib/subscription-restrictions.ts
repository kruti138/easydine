import { t, type LanguageCode } from './i18n';

export type FeatureRestrictionKey =
  | 'games_enabled'
  | 'analytics_enabled'
  | 'inventory_enabled'
  | 'CUSTOMER_GAMES'
  | 'MULTIPLAYER_GAMES'
  | 'SPIN_WIN'
  | 'INVENTORY_MANAGEMENT'
  | 'MULTI_STATION_KDS'
  | 'CUSTOM_BRANDING'
  | 'ADVANCED_ANALYTICS'
  | 'WHATSAPP_NOTIFICATIONS'
  | (string & {});

export const SOFTDINE_SUPPORT_PATH = '/#contact';

const FEATURE_TRANSLATION_KEYS: Record<string, string> = {
  games_enabled: 'featureNameCustomerGames',
  CUSTOMER_GAMES: 'featureNameCustomerGames',
  'customer games': 'featureNameCustomerGames',
  'wait & play customer games': 'featureNameCustomerGames',
  MULTIPLAYER_GAMES: 'featureNameMultiplayerGames',
  'multiplayer games': 'featureNameMultiplayerGames',
  TABLE_CHALLENGE: 'featureNameMultiplayerGames',
  SPIN_WIN: 'featureNameSpinWin',
  'spin & win': 'featureNameSpinWin',
  inventory_enabled: 'featureNameInventory',
  INVENTORY_MANAGEMENT: 'featureNameInventory',
  'inventory management': 'featureNameInventory',
  'inventory & recipe management': 'featureNameInventory',
  'ingredient and recipe management': 'featureNameInventory',
  'recipe inventory management': 'featureNameInventory',
  MULTI_STATION_KDS: 'featureNameMultiStationKds',
  'multi-station kitchen display': 'featureNameMultiStationKds',
  'multi-station kds': 'featureNameMultiStationKds',
  CUSTOM_BRANDING: 'featureNameCustomBranding',
  'custom branding': 'featureNameCustomBranding',
  analytics_enabled: 'featureNameAdvancedAnalytics',
  ADVANCED_ANALYTICS: 'featureNameAdvancedAnalytics',
  'advanced analytics': 'featureNameAdvancedAnalytics',
  'advanced analytics & reports': 'featureNameAdvancedAnalytics',
  'advanced analytics and reports': 'featureNameAdvancedAnalytics',
  WHATSAPP_NOTIFICATIONS: 'featureNameWhatsapp',
  'whatsapp notifications': 'featureNameWhatsapp',
};

export function normalizeLanguageCode(raw?: string | null): LanguageCode {
  const code = String(raw || '').trim().toLowerCase().split('-')[0];
  if (code === 'gu' || code === 'hi') return code;
  return 'en';
}

export function getActiveLanguage(explicit?: string | null): LanguageCode {
  if (explicit) return normalizeLanguageCode(explicit);
  if (typeof document !== 'undefined') {
    return normalizeLanguageCode(document.documentElement.lang);
  }
  return 'en';
}

function humanizeFeatureKey(raw: string): string {
  return raw
    .trim()
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Resolves a plan feature key or raw label to a localized, human-readable display name.
 */
export function resolveFeatureName(
  featureOrLabel: string | undefined,
  lang: LanguageCode = getActiveLanguage()
): string {
  const raw = (featureOrLabel || '').trim();
  if (!raw) return t(lang, 'featureNameDefault');

  const directKey = FEATURE_TRANSLATION_KEYS[raw] || FEATURE_TRANSLATION_KEYS[raw.toLowerCase()];
  if (directKey) return t(lang, directKey);

  return humanizeFeatureKey(raw);
}

export type ClassifiedSubscriptionError =
  | { kind: 'FEATURE_LOCKED'; featureKey?: string; featureName: string; message: string }
  | { kind: 'LIMIT_REACHED'; message: string }
  | { kind: 'SUBSCRIPTION_SUSPENDED'; message: string }
  | { kind: 'SUBSCRIPTION_EXPIRED'; message: string }
  | { kind: 'CUSTOMER_FEATURE_UNAVAILABLE'; message: string }
  | { kind: 'PERMISSION_DENIED'; message: string }
  | { kind: 'UNAUTHENTICATED'; message: string }
  | { kind: 'NETWORK_ERROR'; message: string }
  | { kind: 'SERVER_ERROR'; message: string }
  | { kind: 'OTHER'; message: string };

/**
 * Classifies API errors so subscription feature locks, plan capacity limits,
 * expired/suspended subscriptions, RBAC permission denials, authentication
 * errors, network failures, and server errors are never conflated.
 */
export function classifySubscriptionError(
  error: unknown,
  fallbackFeature?: FeatureRestrictionKey,
  lang: LanguageCode = getActiveLanguage()
): ClassifiedSubscriptionError {
  if (error instanceof TypeError) {
    return { kind: 'NETWORK_ERROR', message: 'Network error. Please check your connection and try again.' };
  }
  const err = error as {
    status?: number;
    code?: string;
    feature?: string;
    featureName?: string;
    message?: string;
  } | null;

  const status = err?.status;
  const code = err?.code;
  const message = String(err?.message || '');

  if (status === 401) {
    return { kind: 'UNAUTHENTICATED', message: 'Your session has expired. Please sign in again.' };
  }

  if (status === 403) {
    if (code === 'SUBSCRIPTION_SUSPENDED') {
      return {
        kind: 'SUBSCRIPTION_SUSPENDED',
        message: message || 'Your SoftDine subscription is currently suspended. Contact SoftDine Support for assistance.',
      };
    }
    if (code === 'SUBSCRIPTION_EXPIRED') {
      return {
        kind: 'SUBSCRIPTION_EXPIRED',
        message: message || 'Your SoftDine subscription has expired. Renew your subscription to resume restaurant operations.',
      };
    }
    if (code === 'FEATURE_UNAVAILABLE' || code === 'ORDERING_UNAVAILABLE' || code === 'GAME_DISABLED') {
      return {
        kind: 'CUSTOMER_FEATURE_UNAVAILABLE',
        message: t(lang, 'featureLockedCustomerDescription'),
      };
    }
    if (
      code === 'PLAN_FEATURE_LOCKED' ||
      /is not included in your current subscription plan|does not include/i.test(message)
    ) {
      const featureKey = err?.feature || fallbackFeature;
      const featureName = resolveFeatureName(err?.featureName || featureKey, lang);
      return {
        kind: 'FEATURE_LOCKED',
        featureKey,
        featureName,
        message: t(lang, 'featureLockedOwnerDescription').replace('{featureName}', featureName),
      };
    }
    if (code === 'PLAN_LIMIT_REACHED' || /\blimit reached\b/i.test(message)) {
      return {
        kind: 'LIMIT_REACHED',
        message: message || 'You have reached the limit for your current subscription plan. Upgrade your plan to add more.',
      };
    }
    return {
      kind: 'PERMISSION_DENIED',
      message: message && !/^Request failed/i.test(message)
        ? message
        : 'You do not have permission for this action.',
    };
  }

  if (status && status >= 500) {
    return { kind: 'SERVER_ERROR', message: 'Server error. Please refresh and try again.' };
  }

  return { kind: 'OTHER', message: message || 'Unable to complete the request.' };
}

export function navigateToSoftDineSupport(): void {
  if (typeof window === 'undefined') return;
  if (window.location.pathname === '/' || window.location.pathname === '/restaurant') {
    const el = document.getElementById('contact');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth' });
      return;
    }
  }
  window.location.assign(SOFTDINE_SUPPORT_PATH);
}
