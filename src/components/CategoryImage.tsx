import { useState } from 'react';
import { UtensilsCrossed } from 'lucide-react';
import { cloudinaryImageSrcSet } from '../lib/image-delivery';

export function CategoryImage({ url, priority = false }: { url?: string; priority?: boolean }) {
  const [failed, setFailed] = useState<string>();
  return (
    <span className="block w-full aspect-square overflow-hidden rounded-full bg-[#FFF3E8]">
      {url && failed !== url ? (
        <img src={url} srcSet={cloudinaryImageSrcSet(url, [160, 320, 480])} sizes="96px"
          alt="" width={160} height={160} loading={priority ? 'eager' : 'lazy'}
          decoding="async" onError={() => setFailed(url)} className="w-full h-full object-cover" />
      ) : (
        <span className="w-full h-full flex items-center justify-center text-[#FC8019]">
          <UtensilsCrossed className="w-1/3 h-1/3" aria-hidden="true" />
        </span>
      )}
    </span>
  );
}
