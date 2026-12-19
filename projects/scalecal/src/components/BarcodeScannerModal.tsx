import { useEffect, useRef, useState } from 'react';
import { Camera, X } from 'lucide-react';

interface BarcodeScannerModalProps {
  onDetected: (barcode: string) => void;
  onClose: () => void;
}

interface DetectedBarcode {
  rawValue?: string;
}

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<DetectedBarcode[]>;
}

interface BarcodeDetectorCtor {
  new (options?: { formats?: string[] }): BarcodeDetectorLike;
}

export function BarcodeScannerModal({ onDetected, onClose }: BarcodeScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onDetectedRef = useRef(onDetected);
  onDetectedRef.current = onDetected;
  const [manualCode, setManualCode] = useState('');
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState(false);

  const detectorSupported =
    typeof window !== 'undefined' &&
    'BarcodeDetector' in window &&
    Boolean(navigator.mediaDevices?.getUserMedia);

  useEffect(() => {
    if (!detectorSupported) {
      setCameraError(
        'Native camera BarcodeDetector is unavailable in this browser. Enter the barcode manually below.',
      );
      return;
    }

    let stream: MediaStream | null = null;
    let rafId = 0;
    let stopped = false;

    async function startCamera() {
      try {
        const Detector = (window as unknown as { BarcodeDetector: BarcodeDetectorCtor })
          .BarcodeDetector;
        const detector = new Detector({
          formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'],
        });

        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        });

        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();
        setCameraActive(true);

        const scanLoop = async () => {
          if (stopped || !videoRef.current) return;
          if (videoRef.current.readyState >= 2) {
            try {
              const found = await detector.detect(videoRef.current);
              const val = found.find((b) => b.rawValue)?.rawValue;
              if (val) {
                stopped = true;
                stream?.getTracks().forEach((t) => t.stop());
                onDetectedRef.current(val);
                return;
              }
            } catch {
              // Ignore single-frame detection errors
            }
          }
          rafId = window.requestAnimationFrame(scanLoop);
        };
        rafId = window.requestAnimationFrame(scanLoop);
      } catch (err) {
        setCameraError(
          err instanceof Error
            ? `Camera unavailable: ${err.message}`
            : 'Unable to access camera.',
        );
      }
    }

    startCamera();

    return () => {
      stopped = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      if (stream) stream.getTracks().forEach((t) => t.stop());
    };
  }, [detectorSupported]);

  function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault();
    const clean = manualCode.trim();
    if (clean) onDetected(clean);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-md">
      <div
        className="glass-pane w-full max-w-md space-y-3 rounded-[18px] p-4"
        style={{ background: 'var(--glass-modal-bg)' }}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Camera className="h-4 w-4" style={{ color: 'var(--ring-cal)' }} />
            <h3 className="text-sm font-semibold">Scan Product Barcode</h3>
          </div>
          <button type="button" onClick={onClose} className="glass-btn rounded-lg p-1">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          className="relative overflow-hidden rounded-xl"
          style={{
            background: 'var(--glass-pill-bg)',
            border: '1px solid var(--glass-divider)',
          }}
        >
          <video ref={videoRef} playsInline muted className="h-52 w-full object-cover" />
          {!cameraActive && (
            <div
              className="absolute inset-0 flex items-center justify-center p-4 text-center text-xs"
              style={{ color: 'var(--glass-muted)' }}
            >
              {cameraError ?? 'Starting rear camera...'}
            </div>
          )}
          {cameraActive && (
            <div
              className="pointer-events-none absolute inset-x-8 top-1/2 h-0.5 -translate-y-1/2"
              style={{ background: 'var(--ring-cal)', boxShadow: 'var(--ring-glow)' }}
            />
          )}
        </div>

        <form onSubmit={handleManualSubmit} className="flex gap-2">
          <input
            type="text"
            inputMode="numeric"
            placeholder="Or enter UPC / EAN barcode..."
            value={manualCode}
            onChange={(e) => setManualCode(e.target.value)}
            className="glass-input flex-1 rounded-xl px-3 py-2 font-mono text-xs"
          />
          <button type="submit" className="glass-cta rounded-xl px-3.5 py-2 text-xs font-semibold">
            Lookup
          </button>
        </form>
      </div>
    </div>
  );
}
