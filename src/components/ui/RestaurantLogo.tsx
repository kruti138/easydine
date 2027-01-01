import { useEffect, useState } from 'react';
import { Store } from 'lucide-react';

interface RestaurantLogoProps {
  src?: string | null;
  name: string;
  alt?: string;
  size?: number;
  className?: string;
  fallbackClassName?: string;
  hideOnError?: boolean;
}

/**
 * Renders an owner-uploaded restaurant logo and falls back cleanly when the
 * URL is missing or fails to load, preventing broken-image icons.
 */
export function RestaurantLogo({
  src,
  name,
  alt,
  size = 52,
  className = 'w-12 h-12 rounded-2xl object-cover border-2 border-white bg-white shrink-0 shadow-md',
  fallbackClassName,
  hideOnError = false,
}: RestaurantLogoProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const cleanSrc = src?.trim();
  if (!cleanSrc || failed) {
    if (hideOnError) return null;
    const initial = name.trim().charAt(0).toUpperCase();
    return (
      <div
        aria-hidden="true"
        className={
          fallbackClassName ||
          'w-12 h-12 rounded-2xl bg-[#FFF3E8] border-2 border-white text-[#C45100] font-extrabold text-lg flex items-center justify-center shrink-0 shadow-md'
        }
      >
        {initial ? <span>{initial}</span> : <Store className="w-5 h-5" />}
      </div>
    );
  }

  return (
    <img
      src={cleanSrc}
      width={size}
      height={size}
      alt={alt ?? `${name} logo`}
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
