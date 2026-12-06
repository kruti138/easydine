import { Leaf } from 'lucide-react';
import { formatDietaryTagLabel } from '../../lib/vegetarian';

interface VegIndicatorProps {
  size?: 'sm' | 'md';
  label?: string;
}

/** Authentic Indian pure-vegetarian green square-and-dot symbol */
export function VegIndicator({ size = 'sm', label = 'Pure Vegetarian' }: VegIndicatorProps) {
  const box = size === 'sm' ? 'w-3.5 h-3.5 rounded-[3px]' : 'w-4 h-4 rounded-[4px]';
  const dot = size === 'sm' ? 'w-1.5 h-1.5' : 'w-2 h-2';

  return (
    <span
      className={`inline-flex items-center justify-center border-[1.5px] border-[#16803C] bg-white shrink-0 ${box}`}
      title={label}
      aria-label={label}
    >
      <span className={`rounded-full bg-[#16803C] ${dot}`} />
    </span>
  );
}

export function DietaryBadges({ tags }: { tags: string[] }) {
  if (!tags || tags.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {tags.map((tag) => {
        const upper = tag.toUpperCase();
        const isSpecial = upper === 'JAIN' || upper === 'VEGAN' || upper === 'SWAMINARAYAN';
        return (
          <span
            key={tag}
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold border ${
              isSpecial
                ? 'bg-[#ECFDF5] text-[#15803D] border-[#16803C]/20'
                : 'bg-[#F7F8FA] text-[#16803C] border-[#E5E7EB]'
            }`}
          >
            <Leaf className="w-2.5 h-2.5" aria-hidden="true" />
            {formatDietaryTagLabel(tag)}
          </span>
        );
      })}
    </div>
  );
}
