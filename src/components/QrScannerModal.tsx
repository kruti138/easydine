import { formAction as globalFormAction } from '../lib/async-action';
import { EdButton as GlobalButton } from './ui/Primitives';
import jsQR from 'jsqr';
import { Camera, QrCode, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

interface QrScannerModalProps {
  open: boolean;
  onClose: () => void;
  onDetected: (targetUrl: string) => void;
  onFallbackManual: () => void;
}

export function extractRestaurantTablePath(rawText: string): string | null {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;

  try {
    const parsed = trimmed.startsWith('http://') || trimmed.startsWith('https://')
      ? new URL(trimmed)
      : new URL(trimmed.startsWith('/') ? trimmed : `/${trimmed}`, 'https://restaurantos.local');
    const match = parsed.pathname.match(/^\/r\/([a-zA-Z0-9_-]+)\/table\/([a-zA-Z0-9_-]+)\/?$/);
    if (!match) return null;
    const slug = match[1];
    const tableNum = match[2];
    const qrToken = parsed.searchParams.get('qr');
    const pin = parsed.searchParams.get('pin');
    const qs = new URLSearchParams();
    if (qrToken) qs.set('qr', qrToken);
    if (pin) qs.set('pin', pin);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return `/r/${encodeURIComponent(slug)}/table/${encodeURIComponent(tableNum)}${suffix}`;
  } catch {
    return null;
  }
}

export function QrScannerModal({ open, onClose, onDetected, onFallbackManual }: QrScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);

  const [cameraStatus, setCameraStatus] = useState<'initializing' | 'scanning' | 'unavailable'>('initializing');
  const [statusMessage, setStatusMessage] = useState('Starting camera to scan your table QR code...');
  const [scanError, setScanError] = useState('');
  const [manualQrUrl, setManualQrUrl] = useState('');

  useEffect(() => {
    if (!open) return;

    let cancelled = false;
    setScanError('');
    setCameraStatus('initializing');
    setStatusMessage('Requesting camera permission...');

    const stopCamera = () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
        streamRef.current = null;
      }
    };

    const handlePayload = (rawValue: string) => {
      const targetPath = extractRestaurantTablePath(rawValue);
      if (targetPath) {
        stopCamera();
        onDetected(targetPath);
        return true;
      }
      setScanError('Scanned QR is not a valid EasyDine dining table code.');
      return false;
    };

    const startScanner = async () => {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraStatus('unavailable');
        setStatusMessage('Live camera scanning is not supported in this browser.');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (cancelled) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        streamRef.current = stream;

        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        setCameraStatus('scanning');
        setStatusMessage('Point your camera at the QR code placed on your dining table.');

        const BarcodeDetectorCtor = (window as any).BarcodeDetector;
        const nativeDetector = BarcodeDetectorCtor ? new BarcodeDetectorCtor({ formats: ['qr_code'] }) : null;

        const scanFrame = async () => {
          if (cancelled || !videoRef.current || !canvasRef.current) return;
          const v = videoRef.current;
          if (v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
            if (nativeDetector) {
              try {
                const detected = await nativeDetector.detect(v);
                if (detected?.length > 0 && detected[0]?.rawValue) {
                  if (handlePayload(detected[0].rawValue)) return;
                }
              } catch {
                // fallback to jsQR below
              }
            }

            const canvas = canvasRef.current;
            canvas.width = v.videoWidth;
            canvas.height = v.videoHeight;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
              const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const code = jsQR(imgData.data, imgData.width, imgData.height, {
                inversionAttempts: 'dontInvert',
              });
              if (code?.data) {
                if (handlePayload(code.data)) return;
              }
            }
          }
          rafRef.current = requestAnimationFrame(scanFrame);
        };

        rafRef.current = requestAnimationFrame(scanFrame);
      } catch (err: any) {
        if (cancelled) return;
        setCameraStatus('unavailable');
        setStatusMessage(
          err?.name === 'NotAllowedError'
            ? 'Camera permission was denied. Please allow camera access or find your restaurant manually.'
            : 'No camera device found or camera is currently in use.'
        );
      }
    };

    startScanner();

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [open, onDetected]);

  if (!open) return null;

  return (
    <div role="dialog" aria-modal="true" aria-label="Scan Table QR Code" className="fixed inset-0 z-50 bg-[#202124]/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="bg-white border border-[#E5E7EB] rounded-t-3xl sm:rounded-3xl w-full max-w-md overflow-hidden shadow-2xl">
        <div className="px-5 py-4 border-b border-[#E5E7EB] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#FFF3E8] border border-[#FC8019]/25 flex items-center justify-center text-[#FC8019]">
              <QrCode className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#202124]">Scan Table QR Code</h3>
              <p className="text-[11px] text-[#686B78]">Instant contactless dine-in ordering</p>
            </div>
          </div>
          <GlobalButton unstyled
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-[#686B78] hover:text-[#202124] hover:bg-[#F7F8FA]"
            aria-label="Close scanner"
          >
            <X className="w-4 h-4" />
          </GlobalButton>
        </div>

        <div className="p-5 space-y-4">
          <div className="relative aspect-square rounded-2xl bg-[#FFF9F3] border border-[#E5E7EB] overflow-hidden flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              className={`w-full h-full object-cover ${cameraStatus === 'scanning' ? 'block' : 'hidden'}`}
            />
            <canvas ref={canvasRef} className="hidden" />

            {cameraStatus === 'scanning' && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-52 h-52 rounded-2xl border-2 border-[#FC8019] shadow-[0_0_0_9999px_rgba(32,33,36,0.45)]" />
              </div>
            )}

            {cameraStatus !== 'scanning' && (
              <div className="p-6 text-center space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-white border border-[#E5E7EB] shadow-xs mx-auto flex items-center justify-center text-[#FC8019]">
                  <Camera className="w-6 h-6" />
                </div>
                <p className="text-xs text-[#686B78] leading-relaxed">{statusMessage}</p>
                <GlobalButton unstyled
                  type="button"
                  onClick={onFallbackManual}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#FC8019] hover:bg-[#E86D0C] text-white font-semibold text-xs shadow-xs"
                >
                  <Search className="w-3.5 h-3.5" /> Find Restaurant Manually
                </GlobalButton>
              </div>
            )}
          </div>

          {scanError && (
            <div className="p-2.5 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/25 text-[#D92D20] text-xs text-center font-medium">
              {scanError}
            </div>
          )}

          <form
            onSubmit={globalFormAction((e) => {
              e.preventDefault();
              const target = extractRestaurantTablePath(manualQrUrl);
              if (target) {
                onDetected(target);
              } else {
                setScanError('Please enter a valid EasyDine table QR link (e.g. /r/saffron-ember/table/T01?qr=...).');
              }
            })}
            className="space-y-2 pt-3 border-t border-[#E5E7EB]"
          >
            <label className="block text-[11px] font-semibold text-[#686B78]">
              Or paste table QR link
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={manualQrUrl}
                onChange={(e) => setManualQrUrl(e.target.value)}
                placeholder="/r/saffron-ember/table/T01?qr=..."
                className="flex-1 px-3 py-2 rounded-xl bg-[#F7F8FA] border border-[#E5E7EB] text-xs text-[#202124] placeholder:text-[#8A8D98] focus:outline-none focus:border-[#FC8019]"
              />
              <GlobalButton unstyled
                type="submit"
                className="px-4 py-2 rounded-xl bg-[#202124] hover:bg-[#32343a] text-xs font-semibold text-white shrink-0"
              >
                Open
              </GlobalButton>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
