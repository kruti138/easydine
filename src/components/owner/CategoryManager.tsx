import { useState } from 'react';
import { EdButton } from '../ui/Primitives';
import { CategoryImage } from '../CategoryImage';
import { MenuImageUpload } from './MenuImageUpload';
import { apiFetch, uploadManagedImage } from '../../lib/api';
import { formAction as globalFormAction } from '../../lib/async-action';
import { notifyAction } from '../../lib/action-feedback';
import { confirmAction } from '../ui/ConfirmAction';
import { VEGETARIAN_DIETARY_TAGS } from '../../lib/vegetarian';

type Category = { id: string; name: string; description?: string; image_url?: string; sort_order: number; is_active: number; dietary_type?: string };
type Draft = { id?: string; name: string; description: string; sortOrder: number; isActive: boolean; dietaryType: string; imageUrl: string };
const field = 'w-full rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] px-3 py-2 text-sm text-[#202124]';

export function CategoryManager({ categories, items, onReload, onManage }: {
  categories: Category[]; items: Array<{ category_id: string }>; onReload: () => Promise<void> | void; onManage: (id: string) => void;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [removeImage, setRemoveImage] = useState(false);
  function open(c?: Category) {
    setFile(null); setRemoveImage(false);
    setDraft(c ? { id: c.id, name: c.name, description: c.description || '', sortOrder: c.sort_order,
      isActive: c.is_active === 1, dietaryType: c.dietary_type || 'BOTH', imageUrl: c.image_url || '' }
      : { name: '', description: '', sortOrder: Math.max(0, ...categories.map(x => x.sort_order)) + 1,
        isActive: true, dietaryType: 'VEGETARIAN', imageUrl: '' });
  }
  async function save() {
    if (!draft) return;
    const result = await apiFetch<{ category: Category }>(draft.id ? '/api/owner/categories/' + draft.id : '/api/owner/categories', {
      method: draft.id ? 'PATCH' : 'POST',
      body: JSON.stringify({ name: draft.name.trim(), description: draft.description, sortOrder: draft.sortOrder,
        isActive: draft.isActive, dietaryType: draft.dietaryType }),
    });
    const id = result.category.id;
    // Retain the created ID if an upload fails so retrying cannot create a duplicate.
    setDraft({ ...draft, id });
    try {
      if (file) await uploadManagedImage('category', file, id);
      else if (removeImage && draft.imageUrl) {
        try { await apiFetch('/api/owner/images/category/' + id, { method: 'DELETE' }); }
        catch (error: any) {
          if (error.status !== 404) throw error;
          await apiFetch('/api/owner/categories/' + id, { method: 'PATCH', body: JSON.stringify({ clearLegacyImage: true }) });
        }
      }
    } catch (error) {
      await onReload();
      throw new Error('Category saved. Image change failed. Retry from this form. ' + (error instanceof Error ? error.message : ''));
    }
    setDraft(null); setFile(null);
    notifyAction({ type: 'success', message: 'Category saved' });
    await onReload();
  }
  async function move(index: number, direction: number) {
    const ids = categories.map(c => c.id);
    const next = index + direction;
    if (next < 0 || next >= ids.length) return;
    [ids[index], ids[next]] = [ids[next], ids[index]];
    await apiFetch('/api/owner/categories/reorder', { method: 'POST', body: JSON.stringify({ categoryIds: ids }) });
    await onReload();
    notifyAction({ type: 'success', message: 'Category order updated' });
  }
  return (
    <section className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-4 space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-bold text-[#202124] ed-ink">Menu Categories ({categories.length})</h3>
        <EdButton type="button" size="sm" onClick={() => open()}>+ Add Category</EdButton>
      </div>
      <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
        {categories.map((c, index) => (
          <article key={c.id} className="border border-[#E5E7EB] rounded-2xl p-3 space-y-3">
            <div className="flex items-center gap-3">
              <div className="w-16 shrink-0"><CategoryImage url={c.image_url} /></div>
              <div className="min-w-0">
                <h4 className="font-bold text-[#202124] ed-ink">{c.name}</h4>
                <p className="text-xs text-[#686B78] ed-muted">{items.filter(i => i.category_id === c.id).length} dishes · {c.is_active === 1 ? 'Active' : 'Inactive'}</p>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <EdButton size="sm" variant="outline" onClick={() => open(c)}>Edit</EdButton>
              <EdButton size="sm" variant="secondary" onClick={() => onManage(c.id)}>Manage Dishes</EdButton>
              <EdButton size="sm" variant="ghost" aria-label={'Move ' + c.name + ' up'} disabled={!index} onClick={() => move(index, -1)}>↑</EdButton>
              <EdButton size="sm" variant="ghost" aria-label={'Move ' + c.name + ' down'} disabled={index === categories.length - 1} onClick={() => move(index, 1)}>↓</EdButton>
              {c.is_active === 1 && <EdButton size="sm" variant="danger" onClick={async () => {
                if (!await confirmAction({ title: 'Archive category?', description: 'Its dishes will be hidden from the customer menu.', confirmLabel: 'Archive' })) return;
                await apiFetch('/api/owner/categories/' + c.id, { method: 'PATCH', body: JSON.stringify({ isActive: false }) });
                await onReload();
              }}>Archive</EdButton>}
            </div>
          </article>
        ))}
      </div>
      {draft && <div role="dialog" aria-modal="true" aria-label="Category details" className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
        <form onSubmit={globalFormAction(save)} className="bg-white rounded-2xl p-5 w-full max-w-md max-h-[90vh] overflow-y-auto space-y-3">
          <h3 className="font-bold text-lg">{draft.id ? 'Edit Category' : 'Add Category'}</h3>
          <label className="block text-sm">Category name<input required maxLength={160} className={field} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
          <MenuImageUpload kind="Category" file={file} url={removeImage ? '' : draft.imageUrl}
            onFile={f => { setFile(f); setRemoveImage(false); }} onRemove={() => { setFile(null); setRemoveImage(true); }} />
          <label className="block text-sm">Description<textarea className={field} value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} /></label>
          <label className="block text-sm">Display order<input type="number" min={0} required className={field} value={draft.sortOrder} onChange={e => setDraft({ ...draft, sortOrder: Number(e.target.value) })} /></label>
          <label className="block text-sm">Dietary classification<select className={field} value={draft.dietaryType} onChange={e => setDraft({ ...draft, dietaryType: e.target.value })}>
            {VEGETARIAN_DIETARY_TAGS.map(t => <option key={t.code} value={t.code}>{t.label}</option>)}
            <option value="BOTH">Mixed</option>
          </select></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.isActive} onChange={e => setDraft({ ...draft, isActive: e.target.checked })} /> Active</label>
          <div className="flex justify-end gap-2">
            <EdButton type="button" variant="outline" onClick={() => setDraft(null)}>Cancel</EdButton>
            <EdButton type="submit">Save Category</EdButton>
          </div>
        </form>
      </div>}
    </section>
  );
}
