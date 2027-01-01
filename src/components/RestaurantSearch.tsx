import { formAction as globalFormAction } from '../lib/async-action';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { LoaderCircle, Search } from 'lucide-react';
import { EdButton } from './ui/Primitives';
import { RestaurantLogo } from './ui/RestaurantLogo';
import { apiFetch } from '../lib/api';

export interface RestaurantSuggestion {
  slug: string;
  name: string;
  logo_url?: string;
  cover_image_url?: string;
  address?: string;
}

export function RestaurantSearch({ onSearch, onSelect }: {
  onSearch: (query: string) => void;
  onSelect: (restaurant: RestaurantSuggestion) => void;
}) {
  const [value, setValue] = useState('');
  const [items, setItems] = useState<RestaurantSuggestion[]>([]);
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const root = useRef<HTMLFormElement>(null);
  const id = useId();
  const query = value.trim();

  useEffect(() => {
    setItems([]);
    setActive(-1);
    if (!open || query.length < 2) { setState('idle'); return; }
    setState('loading');
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      apiFetch<{ restaurants: RestaurantSuggestion[] }>('/api/public/restaurants/search?q=' + encodeURIComponent(query),
        { signal: controller.signal })
        .then(result => {
          if (controller.signal.aborted) return;
          setItems(result.restaurants.slice(0, 8));
          setState('ready');
        })
        .catch(() => { if (!controller.signal.aborted) setState('error'); });
    }, 275);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, open]);

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);

  const select = (item: RestaurantSuggestion) => {
    setValue(item.name);
    setOpen(false);
    setActive(-1);
    onSelect(item);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setOpen(false);
    onSearch(query);
  };
  const visible = open && query.length >= 2;
  return (
    <form ref={root} onSubmit={globalFormAction(submit)} className="bg-white p-2 rounded-2xl border border-[#E5E7EB] shadow-[0_8px_24px_rgba(32,33,36,0.08)] flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
      <div className="relative flex-1 min-w-0">
        <Search className="w-4 h-4 text-[#686B78] absolute left-3.5 top-3 pointer-events-none" aria-hidden="true" />
        <input
          role="combobox" aria-label="Search restaurants" aria-autocomplete="list"
          aria-expanded={visible} aria-controls={id + '-list'}
          aria-activedescendant={visible && active >= 0 ? id + '-option-' + active : undefined}
          value={value} maxLength={100} autoComplete="off"
          onChange={event => { setValue(event.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onBlur={event => { if (!root.current?.contains(event.relatedTarget as Node)) setOpen(false); }}
          onKeyDown={event => {
            if (event.key === 'Escape') { setOpen(false); setActive(-1); }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              setOpen(true);
              if (items.length) setActive(index => event.key === 'ArrowDown'
                ? (index + 1) % items.length : (index <= 0 ? items.length - 1 : index - 1));
            }
            if (event.key === 'Enter' && visible && active >= 0 && items[active]) {
              event.preventDefault(); select(items[active]);
            }
          }}
          placeholder="Search restaurants, cuisine or city..."
          className="w-full pl-10 pr-3 py-2.5 rounded-xl bg-transparent text-sm text-[#202124] placeholder:text-[#8A8D98] focus:outline-none"
        />
        {visible && (
          <div className="absolute top-full left-0 right-0 mt-2 z-30 rounded-xl border border-[#E5E7EB] bg-white shadow-lg overflow-hidden">
            {state === 'loading' && <div role="status" className="flex items-center gap-2 p-3 text-sm text-[#686B78]"><LoaderCircle className="w-4 h-4 animate-spin" /> Searching…</div>}
            {state === 'error' && <p role="status" className="p-3 text-sm text-[#686B78]">Search unavailable. Please try again.</p>}
            {state === 'ready' && !items.length && <p role="status" className="p-3 text-sm text-[#686B78]">No restaurants found</p>}
            <ul id={id + '-list'} role="listbox" aria-label="Restaurant suggestions">
              {state === 'ready' && items.map((item, index) => {
                const start = item.name.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
                const image = item.logo_url || item.cover_image_url;
                return (
                  <li key={item.slug} id={id + '-option-' + index} role="option" aria-selected={active === index}
                    onPointerDown={event => event.preventDefault()} onClick={() => select(item)}
                    className={`flex items-center gap-3 p-2.5 cursor-pointer ${active === index ? 'bg-[#FFF3E8]' : 'hover:bg-[#FFF9F3]'}`}>
                    <RestaurantLogo
                      src={image}
                      name={item.name}
                      alt=""
                      size={40}
                      className="w-10 h-10 rounded-lg object-cover bg-white shrink-0"
                      fallbackClassName="w-10 h-10 rounded-lg bg-[#FFF3E8] text-[#C45100] font-bold text-sm flex items-center justify-center shrink-0"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-[#202124] truncate">
                        {start < 0 ? item.name : <>{item.name.slice(0, start)}<mark className="bg-transparent text-[#C45100] font-bold">{item.name.slice(start, start + query.length)}</mark>{item.name.slice(start + query.length)}</>}
                      </span>
                      {item.address && <span className="block text-xs text-[#686B78] truncate">{item.address}</span>}
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
      <EdButton type="submit" size="md" className="shrink-0">Find Restaurants</EdButton>
    </form>
  );
}
