import { UtensilsCrossed } from 'lucide-react';
import { VegIndicator } from './ui/VegIndicator';

const hero = '/src/assets/images/hero_saffron_bistro_1796100277404.webp';
const dishes = [
  { name: 'Tandoori Paneer Tikka', alt: 'Char-grilled paneer tikka skewers with mint chutney',
    src: '/src/assets/images/dish_paneer_tikka_1796100277273.webp' },
  { name: 'Saffron Dum Biryani', alt: 'Clay pot saffron dum biryani with raita',
    src: '/src/assets/images/dish_biryani_pot_1796100277940.webp' },
];

export function foodPhotoSrcSet(src: string) {
  if (!import.meta.env.PROD || !/^\/src\/assets\/images\/(dish|hero)_[a-z0-9_]+\.webp$/.test(src)) return;
  const widths = [160, 384, 640].map(width => src.replace('.webp', '-' + width + '.webp') + ' ' + width + 'w');
  return [...widths, src + (src === hero ? ' 1376w' : ' 1200w')].join(', ');
}

export function LandingPhotos() {
  return (
    <div className="lg:col-span-6">
      <div className="grid grid-cols-2 sm:grid-cols-12 gap-3 sm:gap-4 items-stretch">
        <div className="col-span-2 sm:col-span-7 relative rounded-3xl overflow-hidden border border-[#E5E7EB] shadow-[0_16px_36px_rgba(32,33,36,0.12)] bg-white">
          <img
            src={hero}
            srcSet={foodPhotoSrcSet(hero)}
            sizes="(min-width: 1024px) 355px, (min-width: 640px) 55vw, 100vw"
            alt="Warm Indian dining table with curries, naan, and rice"
            width={1376}
            height={768}
            fetchPriority="high"
            className="w-full h-full min-h-[220px] sm:min-h-[340px] object-cover"
          />
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#202124]/85 via-[#202124]/30 to-transparent p-4">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/95 text-[#16803C] text-[11px] font-bold mb-1.5">
              <UtensilsCrossed className="w-3.5 h-3.5" aria-hidden="true" /> Fresh Dine-In Table Experience
            </div>
            <div className="text-white font-bold text-sm sm:text-base">
              Browse Menus · Customize · Track Live
            </div>
          </div>
        </div>

        <div className="col-span-2 sm:col-span-5 grid grid-cols-2 sm:flex sm:flex-col gap-3 sm:gap-4">
          {dishes.map(dish => (
            <div key={dish.src} className="flex-1 relative rounded-2xl overflow-hidden border border-[#E5E7EB] shadow-md bg-white">
              <img
                src={dish.src}
                srcSet={foodPhotoSrcSet(dish.src)}
                sizes="(min-width: 1024px) 250px, (min-width: 640px) 40vw, 50vw"
                loading="lazy"
                alt={dish.alt}
                width={800}
                height={600}
                className="w-full h-full min-h-[120px] sm:min-h-[160px] object-cover"
              />
              <div className="absolute bottom-2 left-2 right-2 px-2 py-1 rounded-lg bg-white/95 text-[#202124] text-[10px] sm:text-[11px] font-bold flex items-center gap-1.5 shadow-xs">
                <VegIndicator size="sm" />
                <span className="leading-tight">{dish.name}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
