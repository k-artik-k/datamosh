import { useCallback, useEffect, useRef, useState } from 'react';
import { BufferTarget, CanvasSource, Mp4OutputFormat, Output, Quality } from 'mediabunny';

type SourceKind = 'none' | 'camera' | 'video';

const FPS = 30;
const FRAME_US = Math.round(1_000_000 / FPS);
const RING_MAX = 8;

function r16(n: number): number {
  return Math.max(64, Math.round(n / 16) * 16);
}

async function pickAvcConfig(width: number, height: number): Promise<VideoEncoderConfig | null> {
  const candidates = ['avc1.42c02a', 'avc1.42001f', 'avc1.42E01E'];
  for (const codec of candidates) {
    const cfg: VideoEncoderConfig = {
      codec,
      width,
      height,
      bitrate: 1_800_000,
      framerate: FPS,
      latencyMode: 'realtime',
    };
    try {
      const res = await VideoEncoder.isConfigSupported(cfg);
      if (res.supported) return res.config ?? cfg;
    } catch {
      // try next profile
    }
  }
  return null;
}

export default function LiveMosh() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoElRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  const encoderRef = useRef<VideoEncoder | null>(null);
  const decoderRef = useRef<VideoDecoder | null>(null);
  const timerRef = useRef<number | null>(null);
  const decodeTsRef = useRef(0);
  const encodeTsRef = useRef(0);
  const frameNumRef = useRef(0);
  const needKeyRef = useRef(true);
  const decoderReadyRef = useRef(false);
  const lastDeltaRef = useRef<Uint8Array | null>(null);
  const ringRef = useRef<Uint8Array[]>([]);
  const pulseCounterRef = useRef(0);
  const cutBurstRef = useRef(0);

  // Recording refs
  const recOutRef = useRef<Output | null>(null);
  const recSrcRef = useRef<CanvasSource | null>(null);
  const recStartTsRef = useRef(0);
  const recLastTsRef = useRef(-1);
  const recBusyRef = useRef(false);
  const recActiveRef = useRef(false);
  const recUrlRef = useRef<string | null>(null);
  const encCodecRef = useRef('avc1.42c02a');

  const [sourceKind, setSourceKind] = useState<SourceKind>('none');
  const [melt, setMelt] = useState(false);
  const [hold, setHold] = useState(false);
  const [pulse, setPulse] = useState(false);
  const [scramble, setScramble] = useState(false);
  const [mirror, setMirror] = useState(true);
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const [recUrl, setRecUrl] = useState<string | null>(null);
  const [status, setStatus] = useState('Choose a camera or video to start real-time H.264 datamoshing.');
  const [error, setError] = useState('');

  const modeRef = useRef({ melt: false, hold: false, pulse: false, scramble: false, mirror: true });
  modeRef.current = { melt, hold, pulse, scramble, mirror };

  const stopRecording = useCallback(async () => {
    if (!recActiveRef.current) return;
    recActiveRef.current = false;
    setRecording(false);
    const out = recOutRef.current;
    const src = recSrcRef.current;
    recOutRef.current = null;
    recSrcRef.current = null;
    if (!out || !src) return;
    try {
      src.close();
      await out.finalize();
      const buf = (out.target as BufferTarget).buffer;
      if (buf && buf.byteLength > 0) {
        const blob = new Blob([buf], { type: 'video/mp4' });
        const url = URL.createObjectURL(blob);
        setRecUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return url;
        });
        recUrlRef.current = url;
        setStatus(`Saved recording (${(blob.size / 1024 / 1024).toFixed(2)} MB MP4).`);
      }
    } catch (err) {
      setError(`Could not finalize recording: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const teardownPipeline = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    try {
      encoderRef.current?.close();
    } catch {
      // ignore closed
    }
    try {
      decoderRef.current?.close();
    } catch {
      // ignore closed
    }
    encoderRef.current = null;
    decoderRef.current = null;
    decoderReadyRef.current = false;
    lastDeltaRef.current = null;
    ringRef.current = [];
    cutBurstRef.current = 0;
    needKeyRef.current = true;
    frameNumRef.current = 0;

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    const v = videoElRef.current;
    if (v) {
      v.pause();
      v.srcObject = null;
      v.removeAttribute('src');
      v.load();
    }
    if (videoUrlRef.current) {
      URL.revokeObjectURL(videoUrlRef.current);
      videoUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      void stopRecording();
      teardownPipeline();
      if (recUrlRef.current) {
        URL.revokeObjectURL(recUrlRef.current);
        recUrlRef.current = null;
      }
    };
  }, [stopRecording, teardownPipeline]);

  const snapPng = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || sourceKind === 'none') return;
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `datamosh-frame-${Date.now()}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, 'image/png');
  }, [sourceKind]);

  const startLoop = useCallback(async (srcW: number, srcH: number, kind: SourceKind) => {
    const canvas = canvasRef.current;
    const videoEl = videoElRef.current;
    if (!canvas || !videoEl) return;

    const aspect = Math.max(0.4, Math.min(2.5, srcW / Math.max(1, srcH)));
    const targetH = aspect >= 1 ? Math.min(480, srcH) : Math.round(Math.min(480, srcW) / aspect);
    const w = r16(aspect >= 1 ? targetH * aspect : Math.min(480, srcW));
    const h = r16(targetH);
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setError('Canvas 2D context unavailable.');
      return;
    }

    const encCfg = await pickAvcConfig(w, h);
    if (!encCfg) {
      setError('No supported H.264 WebCodecs encoder found in this browser.');
      return;
    }
    encCodecRef.current = encCfg.codec;

    const pushToDecoder = (type: 'key' | 'delta', data: Uint8Array) => {
      const dec = decoderRef.current;
      if (!dec || dec.state !== 'configured') return;
      decodeTsRef.current += FRAME_US;
      try {
        dec.decode(
          new EncodedVideoChunk({
            type,
            timestamp: decodeTsRef.current,
            duration: FRAME_US,
            data,
          })
        );
      } catch {
        needKeyRef.current = true;
      }
    };

    const decoder = new VideoDecoder({
      output: (frame) => {
        ctx.save();
        if (kind === 'camera' && modeRef.current.mirror) {
          ctx.translate(w, 0);
          ctx.scale(-1, 1);
        }
        ctx.drawImage(frame, 0, 0, w, h);
        ctx.restore();
        frame.close();
        if (recActiveRef.current && recSrcRef.current && !recBusyRef.current) {
          const ts = Math.max(
            recLastTsRef.current + 1 / 120,
            (performance.now() - recStartTsRef.current) / 1000
          );
          recLastTsRef.current = ts;
          recBusyRef.current = true;
          recSrcRef.current
            .add(ts, 1 / FPS)
            .catch(() => {})
            .finally(() => {
              recBusyRef.current = false;
            });
          setRecSec(ts);
        }
      },
      error: () => {
        needKeyRef.current = true;
      },
    });

    const encoder = new VideoEncoder({
      output: (chunk, meta) => {
        if (!decoderReadyRef.current && meta?.decoderConfig) {
          try {
            decoder.configure(meta.decoderConfig);
            decoderReadyRef.current = true;
          } catch {
            setError('Failed to initialize H.264 VideoDecoder.');
            return;
          }
        }
        const buf = new Uint8Array(chunk.byteLength);
        chunk.copyTo(buf);

        const { hold: isHold, pulse: isPulse, scramble: isScramble } = modeRef.current;
        if (chunk.type === 'delta' && buf.byteLength > 24 && !isHold) {
          lastDeltaRef.current = buf;
          const ring = ringRef.current;
          ring.push(buf);
          if (ring.length > RING_MAX) ring.shift();
        }

        if (cutBurstRef.current > 0 && lastDeltaRef.current && chunk.type !== 'key') {
          cutBurstRef.current--;
          pushToDecoder('delta', lastDeltaRef.current);
          return;
        }
        if (isHold && lastDeltaRef.current && chunk.type !== 'key') {
          pushToDecoder('delta', lastDeltaRef.current);
          return;
        }
        if (isScramble && ringRef.current.length >= 2 && chunk.type !== 'key') {
          const idx = Math.floor(Math.random() * ringRef.current.length);
          pushToDecoder('delta', ringRef.current[idx]);
          return;
        }
        if (isPulse && lastDeltaRef.current && chunk.type !== 'key') {
          pulseCounterRef.current++;
          const phase = pulseCounterRef.current % 12;
          if (phase >= 7) {
            pushToDecoder('delta', lastDeltaRef.current);
            return;
          }
        }
        pushToDecoder(chunk.type === 'key' ? 'key' : 'delta', buf);
      },
      error: (err) => {
        setError(`Encoder error: ${err.message}`);
      },
    });

    encoder.configure(encCfg);
    encoderRef.current = encoder;
    decoderRef.current = decoder;
    decodeTsRef.current = 0;
    encodeTsRef.current = 0;
    frameNumRef.current = 0;
    needKeyRef.current = true;
    setSourceKind(kind);
    setStatus(`Live · ${w}×${h} @ ${FPS}fps H.264`);

    timerRef.current = window.setInterval(() => {
      const enc = encoderRef.current;
      const vid = videoElRef.current;
      if (!enc || enc.state !== 'configured' || !vid || vid.readyState < 2) return;
      if (enc.encodeQueueSize >= 4) return;

      const { melt: isMelt, hold: isHold, pulse: isPulse, scramble: isScramble } = modeRef.current;
      const autoRefresh =
        !isMelt &&
        !isHold &&
        !isPulse &&
        !isScramble &&
        frameNumRef.current > 0 &&
        frameNumRef.current % (FPS * 2) === 0;
      const forceKey = needKeyRef.current || autoRefresh;
      needKeyRef.current = false;

      encodeTsRef.current += FRAME_US;
      frameNumRef.current++;
      try {
        const vf = new VideoFrame(vid, { timestamp: encodeTsRef.current, duration: FRAME_US });
        enc.encode(vf, { keyFrame: forceKey });
        vf.close();
      } catch {
        // Ignore transient resize/seek frame glitches.
      }
    }, Math.round(1000 / FPS));
  }, []);

  const startCamera = async () => {
    setError('');
    await stopRecording();
    teardownPipeline();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: FPS } },
        audio: false,
      });
      streamRef.current = stream;
      const v = videoElRef.current!;
      v.srcObject = stream;
      v.muted = true;
      await v.play();
      await startLoop(v.videoWidth || 640, v.videoHeight || 360, 'camera');
    } catch (err) {
      teardownPipeline();
      setSourceKind('none');
      setError(`Camera unavailable: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const startLocalVideo = async (file: File) => {
    setError('');
    await stopRecording();
    teardownPipeline();
    const url = URL.createObjectURL(file);
    videoUrlRef.current = url;
    try {
      const v = videoElRef.current!;
      v.src = url;
      v.loop = true;
      v.muted = true;
      v.playsInline = true;
      await v.play();
      await startLoop(v.videoWidth || 640, v.videoHeight || 360, 'video');
    } catch (err) {
      teardownPipeline();
      setSourceKind('none');
      setError(`Could not play video: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const toggleRecording = async () => {
    if (recording) {
      await stopRecording();
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas || sourceKind === 'none') return;
    setError('');
    try {
      const src = new CanvasSource(canvas, {
        codec: 'avc',
        fullCodecString: encCodecRef.current,
        quality: new Quality('high'),
      });
      const out = new Output({
        format: new Mp4OutputFormat(),
        target: new BufferTarget(),
      });
      out.addVideoTrack(src);
      await out.start();
      recSrcRef.current = src;
      recOutRef.current = out;
      recStartTsRef.current = performance.now();
      recLastTsRef.current = -1;
      recBusyRef.current = false;
      recActiveRef.current = true;
      setRecSec(0);
      setRecording(true);
    } catch (err) {
      setError(`Recording failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // Live keyboard triggers: M melt, H hold, P pulse, X scramble, C burst cut, S snap PNG, R/Space reset
  useEffect(() => {
    if (sourceKind === 'none') return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      const k = e.key.toLowerCase();
      if (k === 'm') setMelt((v) => !v);
      else if (k === 'h') setHold((v) => !v);
      else if (k === 'p') setPulse((v) => !v);
      else if (k === 'x') setScramble((v) => !v);
      else if (k === 'c') cutBurstRef.current = 10;
      else if (k === 's') snapPng();
      else if (k === 'r' || e.key === ' ') {
        e.preventDefault();
        setHold(false);
        setPulse(false);
        setScramble(false);
        cutBurstRef.current = 0;
        needKeyRef.current = true;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sourceKind, snapPng]);

  return (
    <section className="live-wrap">
      <div className="live-bar">
        <button type="button" onClick={() => void startCamera()}>
          Use camera
        </button>
        <button type="button" onClick={() => fileRef.current?.click()}>
          Load video
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="video/*"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void startLocalVideo(f);
            e.target.value = '';
          }}
        />
        {sourceKind === 'camera' && (
          <button
            type="button"
            className="icon"
            onClick={() => setMirror((v) => !v)}
          >
            {mirror ? 'Mirrored' : 'Normal'}
          </button>
        )}
        {sourceKind !== 'none' && (
          <button
            type="button"
            onClick={() => {
              void stopRecording();
              teardownPipeline();
              setSourceKind('none');
              setMelt(false);
              setHold(false);
              setPulse(false);
              setScramble(false);
              setStatus('Stopped.');
            }}
          >
            Stop
          </button>
        )}
        <span className="status" style={{ marginLeft: 'auto' }}>
          {status}
        </span>
      </div>

      <video ref={videoElRef} muted playsInline style={{ display: 'none' }} />

      <div className="live-stage">
        <canvas ref={canvasRef} className={sourceKind === 'none' ? 'live-hidden' : ''} />
        {sourceKind === 'none' && (
          <div className="live-empty">
            Live real-time H.264 encoder → decoder loop. Pick Camera or Load video to trigger melts, smears, and scrambles on the fly.
          </div>
        )}
      </div>

      {sourceKind !== 'none' && (
        <div className="live-controls">
          <button
            type="button"
            className={melt ? 'primary' : ''}
            onClick={() => setMelt((v) => !v)}
            title="Stops automatic keyframes so motion smears across the current frame"
          >
            Melt (M)
          </button>
          <button
            type="button"
            className={hold ? 'primary' : ''}
            onClick={() => setHold((v) => !v)}
            title="Replays the last motion P-frame for liquid trails"
          >
            Hold (H)
          </button>
          <button
            type="button"
            className={pulse ? 'primary' : ''}
            onClick={() => setPulse((v) => !v)}
            title="Bursts repeated motion P-frames rhythmically"
          >
            Pulse (P)
          </button>
          <button
            type="button"
            className={scramble ? 'primary' : ''}
            onClick={() => setScramble((v) => !v)}
            title="Randomly shuffles recent motion deltas for live chaos"
          >
            Scramble (X)
          </button>
          <button
            type="button"
            onClick={() => {
              cutBurstRef.current = 10;
            }}
            title="Fire a quick 10-frame motion burst on demand"
          >
            Burst (C)
          </button>
          <button
            type="button"
            onClick={() => {
              setHold(false);
              setPulse(false);
              setScramble(false);
              cutBurstRef.current = 0;
              needKeyRef.current = true;
            }}
            title="Insert a clean keyframe to snap back to crisp video"
          >
            Reset (R)
          </button>
          <button type="button" onClick={snapPng} title="Save current glitched frame as PNG (S)">
            Snap PNG
          </button>
          <button
            type="button"
            className={recording ? 'rec-active' : ''}
            onClick={() => void toggleRecording()}
          >
            {recording ? `■ Stop (${recSec.toFixed(1)}s)` : '● Record MP4'}
          </button>
        </div>
      )}

      {error && (
        <div className="error-box">
          <pre>{error}</pre>
          <button className="icon" onClick={() => setError('')}>
            Dismiss
          </button>
        </div>
      )}

      {recUrl && (
        <div className="output">
          <video src={recUrl} controls loop autoPlay playsInline />
          <div className="output-foot">
            <span className="status">Live recording ready</span>
            <a className="btn-link primary" href={recUrl} download={`datamosh-live-${Date.now()}.mp4`}>
              Download .mp4
            </a>
          </div>
        </div>
      )}
    </section>
  );
}
