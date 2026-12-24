import { AlertTriangle, Search, X } from 'lucide-react';
import { useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { notifyAction, actionErrorMessage } from '../../lib/action-feedback';
import { loadingLabel as defaultLoadingLabel } from '../../lib/async-action';

type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'success';
type ButtonSize = 'sm' | 'md' | 'lg';

export function EdButton({
  variant = 'primary',
  size = 'md',
  className = '',
  children,
  unstyled = false,
  loading = false,
  loadingLabel,
  onClick,
  disabled,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  unstyled?: boolean;
  loading?: boolean;
  loadingLabel?: string;
}) {
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [pendingLabel, setPendingLabel] = useState('');
  const variants: Record<ButtonVariant, string> = {
    primary: 'bg-[#FC8019] hover:bg-[#E86D0C] text-white shadow-sm border border-transparent',
    secondary: 'bg-[#FFF3E8] hover:bg-[#FFE6CE] text-[#C45100] border border-[#FC8019]/25',
    outline: 'bg-white hover:bg-[#F7F8FA] text-[#202124] border border-[#E5E7EB]',
    ghost: 'bg-transparent hover:bg-[#F7F8FA] text-[#686B78] hover:text-[#202124] border border-transparent',
    danger: 'bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[#D92D20] border border-[#D92D20]/25',
    success: 'bg-[#16803C] hover:bg-[#15803D] text-white shadow-sm border border-transparent',
  };
  const sizes: Record<ButtonSize, string> = {
    sm: 'px-3 py-1.5 text-xs rounded-xl min-h-[36px]',
    md: 'px-4 py-2.5 text-xs sm:text-sm rounded-xl min-h-[42px]',
    lg: 'px-6 py-3.5 text-sm rounded-2xl min-h-[48px]',
  };
  const hasHidden = /\bhidden\b/.test(className);
  return (
    <button
      {...props}
      disabled={disabled || loading || pending}
      aria-busy={loading || pending || undefined}
      onClick={(event) => {
        if (inFlight.current || loading || disabled) { event.preventDefault(); return; }
        const button = event.currentTarget;
        if (button.type === 'submit' && button.form) { onClick?.(event); return; }
        inFlight.current = true;
        let result: unknown;
        try { result = onClick?.(event); }
        catch (error) {
          inFlight.current = false;
          notifyAction({ type: 'error', message: actionErrorMessage(error), persistent: true });
          return;
        }
        if (result && typeof (result as Promise<unknown>).then === 'function') {
          setPendingLabel(defaultLoadingLabel(button.textContent || ''));
          setPending(true);
          void Promise.resolve(result).catch(error => notifyAction({ type: 'error', message: actionErrorMessage(error) }))
            .finally(() => { inFlight.current = false; setPending(false); });
        } else inFlight.current = false;
      }}
      className={`ed-button ${unstyled ? '' : `${hasHidden ? '' : 'inline-flex '}items-center justify-center gap-2 font-semibold transition-all duration-150 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${variants[variant]} ${sizes[size]}`} ${className}`}
    >
      {(loading || pending) ? <><span className="ed-spinner" aria-hidden="true" />{loadingLabel || pendingLabel || children}</> : children}
    </button>
  );
}

export function EdCard({
  className = '',
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={`ed-surface bg-white border border-[#E5E7EB] rounded-2xl shadow-[0_2px_10px_rgba(32,33,36,0.04)] ${className}`}>
      {children}
    </div>
  );
}

type BadgeTone = 'neutral' | 'orange' | 'green' | 'warning' | 'danger' | 'info';

export function EdBadge({
  tone = 'neutral',
  className = '',
  children,
}: {
  tone?: BadgeTone;
  className?: string;
  children: ReactNode;
}) {
  const tones: Record<BadgeTone, string> = {
    neutral: 'bg-[#F7F8FA] text-[#686B78] border-[#E5E7EB]',
    orange: 'bg-[#FFF3E8] text-[#C45100] border-[#FC8019]/25',
    green: 'bg-[#ECFDF5] text-[#15803D] border-[#16803C]/25',
    warning: 'bg-[#FFFBEB] text-[#B45309] border-[#B45309]/25',
    danger: 'bg-[#FEF2F2] text-[#D92D20] border-[#D92D20]/25',
    info: 'bg-[#EFF6FF] text-[#1D4ED8] border-[#1D4ED8]/20',
  };
  return (
    <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${tones[tone]} ${className}`}>
      {children}
    </span>
  );
}

export function EdInput({
  label,
  error,
  className = '',
  ...props
}: InputHTMLAttributes<HTMLInputElement> & {
  label?: string;
  error?: string;
}) {
  return (
    <label className="block space-y-1.5">
      {label && <span className="block text-xs font-semibold text-[#202124]">{label}</span>}
      <input
        {...props}
        className={`w-full px-3.5 py-2.5 rounded-xl bg-white border text-sm text-[#202124] placeholder:text-[#8A8D98] focus:outline-none focus:border-[#FC8019] focus:ring-2 focus:ring-[#FC8019]/15 transition-colors ${
          error ? 'border-[#D92D20]' : 'border-[#E5E7EB]'
        } ${className}`}
      />
      {error && <span className="block text-[11px] text-[#D92D20] font-medium">{error}</span>}
    </label>
  );
}

export function EdSearchBar({
  value,
  onChange,
  placeholder = 'Search...',
  onClear,
  className = '',
  ariaLabel = 'Search',
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  onClear?: () => void;
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <div className={`relative flex items-center ${className}`}>
      <Search className="w-4 h-4 text-[#686B78] absolute left-3.5 pointer-events-none" aria-hidden="true" />
      <input
        type="search"
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full pl-10 pr-9 py-2.5 rounded-xl bg-white border border-[#E5E7EB] text-sm text-[#202124] placeholder:text-[#8A8D98] focus:outline-none focus:border-[#FC8019] focus:ring-2 focus:ring-[#FC8019]/15 shadow-xs"
      />
      {value && (
        <EdButton unstyled
          type="button"
          onClick={() => (onClear ? onClear() : onChange(''))}
          aria-label="Clear search"
          className="absolute right-2.5 p-1 rounded-full text-[#686B78] hover:text-[#202124] hover:bg-[#F7F8FA]"
        >
          <X className="w-3.5 h-3.5" />
        </EdButton>
      )}
    </div>
  );
}

export function EdSkeleton({ className = 'h-24 w-full' }: { className?: string }) {
  return <div className={`rounded-2xl bg-[#E5E7EB]/60 animate-pulse ${className}`} aria-hidden="true" />;
}

export function EdEmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="ed-surface bg-white border border-[#E5E7EB] rounded-2xl p-8 sm:p-10 text-center space-y-3">
      <div className="w-12 h-12 rounded-2xl bg-[#FFF3E8] text-[#C45100] flex items-center justify-center mx-auto">
        {icon}
      </div>
      <h3 className="text-base font-bold text-[#202124] ed-ink">{title}</h3>
      <p className="text-xs sm:text-sm text-[#686B78] ed-muted max-w-md mx-auto leading-relaxed">{description}</p>
      {action && <div className="pt-1">{action}</div>}
    </div>
  );
}

export function EdErrorState({
  title = 'Something went wrong',
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div role="alert" className="bg-[#FEF2F2] border border-[#D92D20]/25 rounded-2xl p-5 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-start gap-3">
        <AlertTriangle className="w-5 h-5 text-[#D92D20] shrink-0 mt-0.5" aria-hidden="true" />
        <div>
          <div className="text-sm font-bold text-[#202124]">{title}</div>
          <div className="text-xs text-[#686B78] mt-0.5">{message}</div>
        </div>
      </div>
      {onRetry && (
        <EdButton size="sm" variant="outline" onClick={onRetry}>
          Retry
        </EdButton>
      )}
    </div>
  );
}

export function EdDialog({
  open,
  onClose,
  title,
  subtitle,
  maxWidth = 'max-w-lg',
  bottomSheetOnMobile = true,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidth?: string;
  bottomSheetOnMobile?: boolean;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className={`fixed inset-0 z-50 bg-[#202124]/55 backdrop-blur-xs flex justify-center ${
        bottomSheetOnMobile ? 'items-end sm:items-center p-0 sm:p-4' : 'items-center p-4'
      }`}
    >
      <div
        className={`ed-animate-in bg-white border border-[#E5E7EB] shadow-[0_20px_50px_rgba(32,33,36,0.2)] w-full ${maxWidth} ed-dialog-panel max-h-[90vh] flex flex-col overflow-hidden ${
          bottomSheetOnMobile ? 'rounded-t-3xl sm:rounded-3xl' : 'rounded-3xl'
        }`}
      >
        <div className="px-5 py-4 border-b border-[#E5E7EB] flex items-start justify-between gap-3 bg-white">
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-bold text-[#202124] [overflow-wrap:anywhere]">{title}</h3>
            {subtitle && <p className="text-xs text-[#686B78] mt-0.5">{subtitle}</p>}
          </div>
          <EdButton unstyled
            type="button"
            onClick={onClose}
            aria-label={`Close ${title}`}
            className="p-2 rounded-xl bg-[#F7F8FA] hover:bg-[#E5E7EB]/60 text-[#686B78] hover:text-[#202124] shrink-0 min-h-[36px] min-w-[36px] flex items-center justify-center"
          >
            <X className="w-4 h-4" />
          </EdButton>
        </div>
        <div className="p-4 sm:p-5 overflow-y-auto overscroll-contain">{children}</div>
      </div>
    </div>
  );
}
