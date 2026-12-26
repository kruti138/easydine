import { useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import { notifyAction } from '../../lib/action-feedback';
import { EdButton } from '../ui/Primitives';
import { CategoryImage } from '../CategoryImage';
import { DishVisual } from '../DishVisual';
import { VegIndicator } from '../ui/VegIndicator';

export function OwnerMenuPreview({ tableNumber, restaurant, onClose }: {
  tableNumber?: string; restaurant: { slug: string; name: string; logo_url?: string; cover_image_url?: string; tagline?: string; currency_symbol?: string };
  onClose: () => void;
}) {
  const [menu, setMenu] = useState<{ categories: any[]; items: any[] } | null>(null);
  const [category, setCategory] = useState('ALL');
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [logoBroken, setLogoBroken] = useState(false);
  const [coverBroken, setCoverBroken] = useState(false);
  useEffect(() => {
    let active = true;
    void apiFetch<{ categories: any[]; menuItems: any[] }>('/api/public/r/' + encodeURIComponent(restaurant.slug) + '/menu').then(data => {
      if (active) setMenu({ categories: data.categories, items: data.menuItems });
    }).catch(() => {
      if (active) { setFailed(true); notifyAction({ type: 'error', message: 'Unable to load menu preview' }); }
    });
    return () => { active = false; };
  }, [attempt, restaurant.slug]);
  const categories = menu?.categories.filter(c => c.is_active === 1) || [];
  const activeIds = new Set(categories.map(c => c.id));
  const items = menu?.items.filter(i => i.is_available === 1 && activeIds.has(i.category_id) &&
    (category === 'ALL' || i.category_id === category)) || [];
  return <div role="dialog" aria-modal="true" aria-label="Customer menu preview" className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-3">
    <div className="bg-[#F7F8FA] rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-4 space-y-4">
      <div className="flex justify-between items-center"><strong>Customer menu preview</strong><EdButton size="sm" variant="outline" onClick={onClose}>Close</EdButton></div>
      <div className="relative h-40 rounded-2xl bg-[#202124] overflow-hidden">
        {restaurant.cover_image_url && !coverBroken && <img src={restaurant.cover_image_url} alt="" onError={() => setCoverBroken(true)} className="w-full h-full object-cover opacity-70" />}
        <div className="absolute bottom-3 left-3 text-white flex items-center gap-3">
          {restaurant.logo_url && !logoBroken && <img src={restaurant.logo_url} alt="" onError={() => setLogoBroken(true)} className="w-10 h-10 rounded-lg object-cover" />}
          <div><h2 className="text-xl font-bold">{restaurant.name}</h2><p className="text-xs">{tableNumber && 'Table ' + tableNumber + ' · '}{restaurant.tagline || 'Good Food. Great Moments.'}</p></div>
        </div>
      </div>
      {failed ? <EdButton onClick={() => { setFailed(false); setAttempt(x => x + 1); }}>Retry</EdButton> : !menu ? <p>Loading menu…</p> : <>
        <div className="flex gap-3 overflow-x-auto">
          {[{ id: 'ALL', name: 'All' }, ...categories].map(c => <EdButton key={c.id} unstyled aria-pressed={category === c.id}
            onClick={() => setCategory(c.id)} className="w-20 shrink-0 flex flex-col items-center gap-1 text-xs font-semibold text-[#202124] ed-ink">
            <span className={'w-full rounded-full p-1 border-2 ' + (category === c.id ? 'border-[#FC8019]' : 'border-transparent')}><CategoryImage url={'image_url' in c ? c.image_url : undefined} /></span><span className="text-center">{c.name}</span>
          </EdButton>)}
        </div>
        <div className="divide-y rounded-xl bg-white">{items.map(i => <div key={i.id} className="flex gap-3 p-3">
          <DishVisual imageUrl={i.image_url} name={i.name} isVeg={i.is_veg} className="w-24 h-24 shrink-0 rounded-xl" />
          <div className="text-[#202124] ed-ink"><VegIndicator size="sm" isVeg={i.is_veg === 1} /><h3 className="font-bold">{i.name}</h3>
            <p className="text-xs text-[#686B78] ed-muted">{i.description}</p><strong>{restaurant.currency_symbol || '₹'}{i.price}</strong></div>
        </div>)}</div>
      </>}
    </div>
  </div>;
}
