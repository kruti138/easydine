import { Cake, Coffee, Flame, Leaf, Soup, Sparkles, Utensils, Wheat } from 'lucide-react';
import { memo, useState } from 'react';
import { cloudinaryImageSrcSet } from '../lib/image-delivery';

interface DishVisualProps {
  imageUrl?: string;
  svgIcon?: string;
  name: string;
  isVeg?: number | boolean;
  className?: string;
  sizes?: string;
  eager?: boolean;
}

export const DishVisual = memo(function DishVisual({
  imageUrl, svgIcon, name, isVeg = true, className = 'w-full h-40', sizes, eager = false,
}: DishVisualProps) {
  const [failedUrl, setFailedUrl] = useState<string>();

  if (imageUrl && imageUrl !== failedUrl) {
    return (
      <div className={`relative overflow-hidden bg-[#F7F8FA] ${className}`}>
        <img
          src={imageUrl}
          srcSet={sizes ? cloudinaryImageSrcSet(imageUrl, [160, 320, 480, 640, 800]) : undefined}
          sizes={sizes}
          width={800}
          height={800}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setFailedUrl(imageUrl)}
          className="w-full h-full object-cover"
        />
      </div>
    );
  }

  const Icon =
    svgIcon === 'flame'
      ? Flame
      : svgIcon === 'cup'
      ? Coffee
      : svgIcon === 'cake'
      ? Cake
      : svgIcon === 'wheat'
      ? Wheat
      : svgIcon === 'leaf'
      ? Leaf
      : svgIcon === 'soup'
      ? Soup
      : svgIcon === 'sparkles'
      ? Sparkles
      : Utensils;

  const surface = isVeg
    ? 'from-[#FFF9F3] via-[#FFF3E8] to-[#FFECD9]'
    : 'from-[#FEF2F2] via-[#FEE2E2] to-[#FECACA]';

  return (
    <div
      className={`relative overflow-hidden bg-gradient-to-br ${surface} flex flex-col items-center justify-center p-3 border border-[#E5E7EB]/70 ${className}`}
    >
      <div className="w-10 h-10 rounded-xl bg-white shadow-xs border border-[#FC8019]/20 flex items-center justify-center text-[#FC8019]">
        <Icon className="w-5 h-5" aria-hidden="true" />
      </div>
      <span className="text-[11px] font-medium text-[#686B78] text-center line-clamp-1 px-1 mt-1.5">{name}</span>
    </div>
  );
});
