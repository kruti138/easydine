import { ArrowUpRight, LifeBuoy, LockKeyhole, UtensilsCrossed } from 'lucide-react';
import { t, type LanguageCode } from '../../lib/i18n';
import {
  getActiveLanguage,
  navigateToSoftDineSupport,
  resolveFeatureName,
  type FeatureRestrictionKey,
} from '../../lib/subscription-restrictions';
import { EdButton, EdCard } from './Primitives';

export type FeatureLockedRole =
  | 'OWNER'
  | 'MANAGER'
  | 'CASHIER'
  | 'WAITER'
  | 'KITCHEN_STAFF'
  | 'CUSTOMER'
  | 'SUPER_ADMIN';

export interface FeatureLockedProps {
  feature?: FeatureRestrictionKey;
  featureName?: string;
  role?: FeatureLockedRole | string;
  lang?: LanguageCode;
  onUpgrade?: () => void;
  onContactSupport?: () => void;
  onBackToMenu?: () => void;
  compact?: boolean;
  className?: string;
}

/**
 * Standardized role-aware restriction state for subscription-controlled features.
 * - OWNER: upgrade CTA + SoftDine Support link.
 * - Staff (MANAGER/CASHIER/WAITER/KITCHEN_STAFF): owner escalation notice without pricing/billing details.
 * - CUSTOMER: neutral restaurant availability notice without any subscription metadata.
 */
export function FeatureLocked({
  feature,
  featureName,
  role = 'CUSTOMER',
  lang,
  onUpgrade,
  onContactSupport,
  onBackToMenu,
  compact = false,
  className = '',
}: FeatureLockedProps) {
  const activeLang = getActiveLanguage(lang);
  const normalizedRole = String(role || 'CUSTOMER').toUpperCase();
  const isOwner = normalizedRole === 'OWNER' || normalizedRole === 'SUPER_ADMIN';
  const isStaff = ['MANAGER', 'CASHIER', 'WAITER', 'KITCHEN_STAFF'].includes(normalizedRole);

  const resolvedName = resolveFeatureName(featureName || feature, activeLang);

  const title = isOwner
    ? t(activeLang, 'featureLockedOwnerTitle')
    : isStaff
      ? t(activeLang, 'featureLockedStaffTitle')
      : t(activeLang, 'featureLockedCustomerTitle');

  const description = isOwner
    ? t(activeLang, 'featureLockedOwnerDescription').replace('{featureName}', resolvedName)
    : isStaff
      ? t(activeLang, 'featureLockedStaffDescription')
      : t(activeLang, 'featureLockedCustomerDescription');

  const handleSupport = () => {
    if (onContactSupport) {
      onContactSupport();
      return;
    }
    navigateToSoftDineSupport();
  };

  return (
    <EdCard
      className={`border-[#E5E7EB] ${
        compact ? 'p-5 sm:p-6' : 'p-7 sm:p-10 max-w-xl mx-auto my-4'
      } ${className}`}
    >
      <div
        role="region"
        aria-label={title}
        className={`flex flex-col ${compact ? 'sm:flex-row sm:items-center sm:justify-between gap-4' : 'items-center text-center gap-4'}`}
      >
        <div className={`flex ${compact ? 'items-start gap-3.5' : 'flex-col items-center gap-3.5'}`}>
          <div
            className="w-12 h-12 rounded-2xl bg-[#FFF3E8] border border-[#FC8019]/25 text-[#C45100] flex items-center justify-center shrink-0 shadow-xs"
            aria-hidden="true"
          >
            <LockKeyhole className="w-5 h-5" />
          </div>

          <div className="space-y-1.5 min-w-0">
            <h3 className="text-base sm:text-lg font-extrabold text-[#202124] ed-ink tracking-tight">
              {title}
            </h3>
            <p className={`text-xs sm:text-sm text-[#686B78] ed-muted leading-relaxed ${compact ? '' : 'max-w-md mx-auto'}`}>
              {description}
            </p>
          </div>
        </div>

        {isOwner && (
          <div className={`flex flex-col ${compact ? 'sm:items-end shrink-0' : 'items-center'} gap-2.5 pt-1`}>
            {onUpgrade && (
              <EdButton type="button" size={compact ? 'sm' : 'md'} onClick={onUpgrade}>
                <span>{t(activeLang, 'featureLockedUpgradeBtn')}</span>
                <ArrowUpRight className="w-4 h-4" aria-hidden="true" />
              </EdButton>
            )}
            <div className="text-xs text-[#686B78] ed-muted flex flex-wrap items-center justify-center gap-1">
              <span>{t(activeLang, 'featureLockedSupportPrompt')}</span>
              <EdButton
                type="button"
                unstyled
                onClick={handleSupport}
                className="inline-flex items-center gap-1 font-semibold text-[#C45100] hover:text-[#FC8019] underline underline-offset-4 cursor-pointer rounded px-0.5 py-0.5 transition-colors"
              >
                <LifeBuoy className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{t(activeLang, 'featureLockedSupportAction')}</span>
              </EdButton>
            </div>
          </div>
        )}

        {!isOwner && !isStaff && onBackToMenu && (
          <div className="pt-1 shrink-0">
            <EdButton type="button" variant="secondary" size={compact ? 'sm' : 'md'} onClick={onBackToMenu}>
              <UtensilsCrossed className="w-4 h-4" aria-hidden="true" />
              <span>{t(activeLang, 'featureLockedBackToMenu')}</span>
            </EdButton>
          </div>
        )}
      </div>
    </EdCard>
  );
}
