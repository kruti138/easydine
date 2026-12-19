interface BrandLogoProps {
  subtitle?: string;
  showPureVeg?: boolean;
  size?: 'sm' | 'md';
  variant?: 'full' | 'mark';
}

export function BrandLogo({
  subtitle = 'by Nirvaan Tech',
  showPureVeg = true,
  size = 'md',
  variant = 'full',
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
        {(showPureVeg || subtitle) && (
          <div className="min-w-0 flex flex-col justify-center">
            {showPureVeg && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#ECFDF5] border border-[#16803C]/25 text-[#16803C] text-[10px] font-bold w-fit">
                <span className="w-1.5 h-1.5 rounded-full bg-[#16803C]" aria-hidden="true" />
                Pure Veg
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
          {showPureVeg && (
            <span className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#ECFDF5] border border-[#16803C]/25 text-[#16803C] text-[10px] font-bold shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-[#16803C]" aria-hidden="true" />
              Pure Veg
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
