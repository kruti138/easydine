import { useEffect, useRef, useState } from 'react';
import { Upload, X } from 'lucide-react';
import { EdButton } from '../ui/Primitives';

export function MenuImageUpload({ kind, file, url, onFile, onRemove }: {
  kind: 'Category' | 'Dish';
  file: File | null;
  url?: string;
  onFile: (file: File) => void;
  onRemove: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!file) { setPreview(''); return; }
    const objectUrl = URL.createObjectURL(file);
    setPreview(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  function select(selected?: File) {
    if (!selected) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(selected.type) || selected.size > 5 * 1024 * 1024) {
      setError('Choose a JPEG, PNG or WebP image up to 5 MB.');
      return;
    }
    setError('');
    onFile(selected);
  }
  const image = preview || url;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#E5E7EB] ed-surface-subtle bg-[#F9FAFB] p-3"
        onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); select(e.dataTransfer.files[0]); }}>
        {image && <img src={image} alt={kind + ' image preview'} className="w-20 h-20 rounded-lg object-cover" />}
        {image && kind === 'Category' && <img src={image} alt="Circular customer preview" className="w-16 h-16 rounded-full object-cover" />}
        <div className="space-y-1">
          <EdButton type="button" size="sm" variant="outline" onClick={() => input.current?.click()}>
            <Upload className="w-4 h-4" /> {image ? 'Replace Image' : 'Upload ' + kind + ' Image'}
          </EdButton>
          <p className="text-xs text-[#686B78] ed-muted">Drop an image here or select one. JPEG, PNG, WebP · 5 MB max.</p>
        </div>
        {image && <EdButton type="button" size="sm" variant="ghost" onClick={() => { setError(''); onRemove(); }}>
          <X className="w-4 h-4" /> Remove Image
        </EdButton>}
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="hidden"
          onChange={e => { select(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </div>
  );
}
