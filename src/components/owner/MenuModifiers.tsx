import { EdButton } from '../ui/Primitives';

type Variant = { name: string; priceDelta: number };
type Addon = { name: string; price: number };
export function MenuModifiers({ variants, addons, onChange }: {
  variants: Variant[]; addons: Addon[]; onChange: (variants: Variant[], addons: Addon[]) => void;
}) {
  const field = 'min-w-0 flex-1 border border-[#E5E7EB] rounded-lg px-2 py-1.5 text-sm ed-surface-subtle ed-ink';
  return <div className="space-y-3">
    <div className="space-y-2">
      <p className="text-sm font-semibold ed-ink">Variants and sizes</p>
      {variants.map((v, i) => <div key={i} className="flex gap-2">
        <input required aria-label="Variant name" placeholder="Size name" className={field} value={v.name}
          onChange={e => onChange(variants.map((x, n) => n === i ? { ...x, name: e.target.value } : x), addons)} />
        <input required aria-label="Additional price" type="number" min="0" step="0.01" className={field} value={v.priceDelta}
          onChange={e => onChange(variants.map((x, n) => n === i ? { ...x, priceDelta: Number(e.target.value) } : x), addons)} />
        <EdButton type="button" size="sm" variant="ghost" aria-label="Remove variant" onClick={() => onChange(variants.filter((_, n) => n !== i), addons)}>×</EdButton>
      </div>)}
      <EdButton type="button" size="sm" variant="outline" onClick={() => onChange([...variants, { name: '', priceDelta: 0 }], addons)}>Add Variant</EdButton>
    </div>
    <div className="space-y-2">
      <p className="text-sm font-semibold ed-ink">Add-ons</p>
      {addons.map((a, i) => <div key={i} className="flex gap-2">
        <input required aria-label="Add-on name" placeholder="Add-on name" className={field} value={a.name}
          onChange={e => onChange(variants, addons.map((x, n) => n === i ? { ...x, name: e.target.value } : x))} />
        <input required aria-label="Add-on price" type="number" min="0" step="0.01" className={field} value={a.price}
          onChange={e => onChange(variants, addons.map((x, n) => n === i ? { ...x, price: Number(e.target.value) } : x))} />
        <EdButton type="button" size="sm" variant="ghost" aria-label="Remove add-on" onClick={() => onChange(variants, addons.filter((_, n) => n !== i))}>×</EdButton>
      </div>)}
      <EdButton type="button" size="sm" variant="outline" onClick={() => onChange(variants, [...addons, { name: '', price: 0 }])}>Add Add-on</EdButton>
    </div>
  </div>;
}
