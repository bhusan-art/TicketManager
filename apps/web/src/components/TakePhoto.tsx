import { Camera, RefreshCw, SwitchCamera, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTouch } from '../lib/media';

/**
 * "Take a photo" of a bill, on every device.
 *
 * - Phones and tablets: opens the phone's own camera app straight away (works over plain http
 *   on the office network too, and inside the Android app).
 * - Computers: opens a webcam window inside the app, with a preview, "Capture", "Retake" and
 *   "Use photo". Needs HTTPS or localhost (browsers only allow cameras there), which the
 *   Windows app takes care of on its own.
 */
export function TakePhoto({
  onFile,
  disabled,
  label = 'Take a photo',
  className = 'btn btn-secondary',
}: {
  onFile: (file: File) => void;
  disabled?: boolean;
  label?: string;
  className?: string;
}) {
  const touch = useTouch();
  const input = useRef<HTMLInputElement>(null);
  const [webcamOpen, setWebcamOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={disabled}
        onClick={() => (touch ? input.current?.click() : setWebcamOpen(true))}
      >
        <Camera size={16} aria-hidden /> {label}
      </button>
      {touch && (
        <input
          ref={input}
          type="file"
          hidden
          accept="image/*"
          capture="environment"
          aria-label={label}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) onFile(file);
            e.target.value = '';
          }}
        />
      )}
      {webcamOpen && (
        <WebcamDialog
          title={label}
          onClose={() => setWebcamOpen(false)}
          onPhoto={(file) => {
            setWebcamOpen(false);
            onFile(file);
          }}
        />
      )}
    </>
  );
}

type CameraState =
  | { kind: 'starting' }
  | { kind: 'live' }
  | { kind: 'taken'; url: string; blob: Blob }
  | { kind: 'error'; message: string };

/** Why the camera could not start, in plain words. */
export function cameraErrorMessage(error: unknown): string {
  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    return 'Your browser only allows the camera on a secure (https://) address or on this computer (localhost). Open TicketManager over https, use the Windows app, or choose a file instead.';
  }
  const name = error instanceof Error || error instanceof DOMException ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Camera access was blocked. Allow the camera for this site (the camera icon in the address bar) and try again.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No camera was found on this computer. Plug in a webcam, or choose a file instead.';
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return 'The camera is busy in another app (for example a video call). Close that app and try again.';
  }
  return 'The camera could not be started. Choose a file instead.';
}

function stamp() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function WebcamDialog({
  title,
  onClose,
  onPhoto,
}: {
  title: string;
  onClose: () => void;
  onPhoto: (file: File) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [state, setState] = useState<CameraState>({ kind: 'starting' });
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [cameraIndex, setCameraIndex] = useState(0);

  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function start() {
      setState({ kind: 'starting' });
      stop();
      const media = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
      if (!media?.getUserMedia) {
        setState({ kind: 'error', message: cameraErrorMessage(null) });
        return;
      }
      try {
        const deviceId = cameras[cameraIndex]?.deviceId;
        const s = await media.getUserMedia({
          audio: false,
          video: deviceId
            ? { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
            : { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        if (cancelled) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream.current = s;
        if (video.current) {
          video.current.srcObject = s;
          await video.current.play().catch(() => undefined);
        }
        setState({ kind: 'live' });
        if (cameras.length === 0 && media.enumerateDevices) {
          const all = await media.enumerateDevices();
          if (!cancelled) setCameras(all.filter((d) => d.kind === 'videoinput'));
        }
      } catch (error) {
        if (!cancelled) setState({ kind: 'error', message: cameraErrorMessage(error) });
      }
    }
    void start();
    return () => {
      cancelled = true;
      stop();
    };
    // cameras is filled once after the first start; only a switch should restart the camera.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cameraIndex, stop]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(
    () => () => {
      if (state.kind === 'taken') URL.revokeObjectURL(state.url);
    },
    [state],
  );

  function capture() {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext('2d')?.drawImage(v, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        setState({ kind: 'taken', blob, url: URL.createObjectURL(blob) });
      },
      'image/jpeg',
      0.9,
    );
  }

  function use() {
    if (state.kind !== 'taken') return;
    stop();
    onPhoto(new File([state.blob], `bill-${stamp()}.jpg`, { type: 'image/jpeg' }));
  }

  return (
    <div className="webcam-backdrop" onClick={onClose}>
      <div
        className="webcam-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="webcam-head">
          <strong>{title}</strong>
          <button type="button" className="icon-btn" aria-label="Close camera" onClick={onClose}>
            <X size={18} aria-hidden />
          </button>
        </div>
        <div className="webcam-stage">
          <video
            ref={video}
            playsInline
            muted
            aria-label="Camera preview"
            hidden={state.kind !== 'live' && state.kind !== 'starting'}
          />
          {state.kind === 'taken' && <img src={state.url} alt="Photo of the bill" />}
          {state.kind === 'starting' && <p className="muted">Starting the camera…</p>}
          {state.kind === 'error' && (
            <p className="webcam-error" role="alert">
              {state.message}
            </p>
          )}
        </div>
        <p className="muted small">
          Hold the bill flat and close to the camera so all the text is readable.
        </p>
        <div className="actions">
          {state.kind === 'live' && cameras.length > 1 && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setCameraIndex((i) => (i + 1) % cameras.length)}
            >
              <SwitchCamera size={16} aria-hidden /> Switch camera
            </button>
          )}
          {state.kind === 'live' && (
            <button type="button" className="btn btn-primary" onClick={capture}>
              <Camera size={16} aria-hidden /> Capture
            </button>
          )}
          {state.kind === 'taken' && (
            <>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setState({ kind: 'live' })}
              >
                <RefreshCw size={16} aria-hidden /> Retake
              </button>
              <button type="button" className="btn btn-primary" onClick={use}>
                Use photo
              </button>
            </>
          )}
          {state.kind === 'error' && (
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
