import { Flame } from 'lucide-react';

interface BrandLogoProps {
  subtitle?: string;
  showPureVeg?: boolean;
  size?: 'sm' | 'md';
}

export function BrandLogo({ subtitle = 'by Nirvaan Tech', showPureVeg = true, size = 'md' }: BrandLogoProps) {
  const iconBox = size === 'sm' ? 'w-8 h-8 rounded-xl' : 'w-9 h-9 rounded-xl';
  const iconSize = size === 'sm' ? 'w-4 h-4' : 'w-5 h-5';
  const titleSize = size === 'sm' ? 'text-sm' : 'text-base';

  return (
    <div className="flex items-center gap-2.5 shrink-0">
      <div
        className={`${iconBox} bg-[#FC8019] flex items-center justify-center text-white shadow-sm`}
        aria-hidden="true"
      >
        <Flame className={iconSize} />
      </div>
      <div className="min-w-0">
        <div className={`font-display font-extrabold tracking-tight leading-none text-[#202124] ed-ink flex items-center gap-1.5 ${titleSize}`}>
          <span>EasyDine</span>
          {showPureVeg && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#ECFDF5] border border-[#16803C]/25 text-[#16803C] text-[10px] font-bold">
              <span className="w-1.5 h-1.5 rounded-full bg-[#16803C]" aria-hidden="true" />
              Pure Veg
            </span>
          )}
        </div>
        {subtitle && <div className="text-[11px] text-[#686B78] ed-muted mt-0.5 leading-none">{subtitle}</div>}
      </div>
    </div>
  );
}
