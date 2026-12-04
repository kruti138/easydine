import { Cake, Coffee, Flame, Leaf, Soup, Sparkles, Utensils, Wheat } from 'lucide-react';
import { useState } from 'react';

interface DishVisualProps {
  imageUrl?: string;
  svgIcon?: string;
  name: string;
  isVeg?: number | boolean;
  className?: string;
}

export function DishVisual({ imageUrl, svgIcon, name, isVeg = true, className = 'w-full h-40' }: DishVisualProps) {
  const [imgError, setImgError] = useState(false);

  if (imageUrl && !imgError) {
    return (
      <div className={`relative overflow-hidden bg-zinc-900 ${className}`}>
        <img
          src={imageUrl}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setImgError(true)}
          className="w-full h-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/55 via-transparent to-transparent pointer-events-none" />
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

  const gradient = isVeg
    ? 'from-zinc-900 via-zinc-900 to-orange-950/50'
    : 'from-zinc-900 via-zinc-900 to-rose-950/50';

  return (
    <div
      className={`relative overflow-hidden bg-gradient-to-br ${gradient} flex flex-col items-center justify-center p-4 border-b border-zinc-800/80 ${className}`}
    >
      <div className="w-12 h-12 rounded-2xl bg-orange-500/10 border border-orange-500/20 flex items-center justify-center text-orange-400 mb-2">
        <Icon className="w-6 h-6" />
      </div>
      <span className="text-xs font-medium text-zinc-400 text-center line-clamp-1 px-2">{name}</span>
    </div>
  );
}
