import { UtensilsCrossed } from 'lucide-react';
import { t, type LanguageCode } from '../../lib/i18n';

interface BrandLogoProps {
  subtitle?: string;
  showTagline?: boolean;
  size?: 'sm' | 'md';
  variant?: 'full' | 'mark';
  language?: LanguageCode;
}

export function BrandLogo({
  subtitle = 'by Nirvaan Tech',
  showTagline = true,
  size = 'md',
  variant = 'full',
  language = 'en',
}: BrandLogoProps) {
  const logoHeight = size === 'sm' ? 'h-8' : 'h-9 sm:h-10';
  const markSize = size === 'sm' ? 'w-8 h-8' : 'w-10 h-10';

  if (variant === 'mark') {
    return (
      <div className="flex items-center gap-2.5 shrink-0 min-w-0">
        <img
          src="/ED_logo_mark.png"
          alt="EasyDine"
          width={256}
          height={256}
          decoding="async"
          className={`${markSize} object-contain select-none shrink-0 bg-transparent`}
        />
        {(showTagline || subtitle) && (
          <div className="min-w-0 flex flex-col justify-center">
            {showTagline && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#ECFDF5] border border-[#16803C]/25 text-[#16803C] text-[10px] font-bold w-fit">
                <UtensilsCrossed className="w-3 h-3 shrink-0" aria-hidden="true" />
                {t(language, 'diningTagline')}
              </span>
            )}
            {subtitle && (
              <div className="text-[11px] text-[#686B78] ed-muted leading-tight truncate mt-0.5">
                {subtitle}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2.5 shrink-0 min-w-0">
      <div className="min-w-0 flex flex-col">
        <div className="flex items-center gap-2 min-w-0">
          <img
            src="/ED_logo.png"
            alt="EasyDine"
            width={1000}
            height={370}
            decoding="async"
            className={`${logoHeight} w-auto object-contain select-none shrink-0 bg-transparent`}
          />
          {showTagline && (
            <span className="hidden md:inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#ECFDF5] border border-[#16803C]/25 text-[#16803C] text-[10px] font-bold shrink-0">
              <UtensilsCrossed className="w-3 h-3 shrink-0" aria-hidden="true" />
              {t(language, 'diningTagline')}
            </span>
          )}
        </div>
        {subtitle && (
          <div className="text-[10px] sm:text-[11px] text-[#686B78] ed-muted leading-none truncate mt-0.5">
            {subtitle}
          </div>
        )}
      </div>
    </div>
  );
}
