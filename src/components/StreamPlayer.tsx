import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';

interface StreamPlayerProps {
  primarySrc: string;
  fallbackUrls?: string[];
  streamType?: 'hls' | 'mp4' | 'youtube' | 'direct' | 'tpstreams';
  title: string;
  onPlaybackError: () => void;
}

type RenderKind = 'hls' | 'mp4' | 'iframe';

function detectStreamKind(url: string, hint?: StreamPlayerProps['streamType']): RenderKind {
  let inspected = url.toLowerCase();
  if (inspected.startsWith('/api/stream-proxy')) {
    try {
      const parsed = new URL(url, 'https://localhost');
      const target = parsed.searchParams.get('url');
      if (target) {
        inspected = `${inspected} ${target.toLowerCase()}`;
      }
    } catch {
      // ignore
    }
  }
  if (inspected.includes('.m3u8')) return 'hls';
  if (
    inspected.includes('.mp4') ||
    inspected.includes('.webm') ||
    inspected.includes('.mov') ||
    inspected.includes('.m4v') ||
    inspected.includes('.mkv')
  ) {
    return 'mp4';
  }
  if (hint === 'hls') return 'hls';
  if (hint === 'mp4') return 'mp4';
  return 'iframe';
}

export const StreamPlayer: React.FC<StreamPlayerProps> = ({
  primarySrc,
  fallbackUrls,
  streamType,
  title,
  onPlaybackError
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const failedIndicesRef = useRef<Set<number>>(new Set());
  const onPlaybackErrorRef = useRef(onPlaybackError);
  onPlaybackErrorRef.current = onPlaybackError;

  const candidates = useMemo(() => {
    const list: string[] = [];
    const seen = new Set<string>();
    for (const u of [primarySrc, ...(fallbackUrls || [])]) {
      const clean = String(u || '').trim();
      if (!clean || seen.has(clean)) continue;
      if (/^https?:\/\//i.test(clean) || (clean.startsWith('/api/') && !clean.startsWith('//'))) {
        seen.add(clean);
        list.push(clean);
      }
    }
    return list;
  }, [primarySrc, fallbackUrls]);

  const [candidateIndex, setCandidateIndex] = useState(0);
  const [kindOverrides, setKindOverrides] = useState<Record<number, RenderKind>>({});

  useEffect(() => {
    failedIndicesRef.current = new Set();
    setCandidateIndex(0);
    setKindOverrides({});
  }, [candidates]);

  const currentUrl = candidates[candidateIndex] || '';
  const detectedKind = detectStreamKind(currentUrl, streamType);
  const kind: RenderKind = kindOverrides[candidateIndex] || detectedKind;

  const advanceOrFail = useCallback(
    (indexToAdvance: number) => {
      if (failedIndicesRef.current.has(indexToAdvance)) return;
      failedIndicesRef.current.add(indexToAdvance);
      if (indexToAdvance + 1 < candidates.length) {
        setCandidateIndex(indexToAdvance + 1);
      } else {
        onPlaybackErrorRef.current();
      }
    },
    [candidates.length]
  );

  // Preflight extensionless same-origin /api/stream-proxy URLs before rendering in iframe
  useEffect(() => {
    if (!currentUrl || kind !== 'iframe' || !currentUrl.startsWith('/api/stream-proxy')) return;
    const activeIdx = candidateIndex;
    const controller = new AbortController();

    fetch(currentUrl, {
      method: 'GET',
      headers: { Range: 'bytes=0-1' },
      signal: controller.signal
    })
      .then((res) => {
        if (!res.ok) {
          controller.abort();
          advanceOrFail(activeIdx);
          return;
        }
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        controller.abort();
        if (ct.includes('mpegurl')) {
          setKindOverrides((prev) => ({ ...prev, [activeIdx]: 'hls' }));
        } else if (ct.startsWith('video/')) {
          setKindOverrides((prev) => ({ ...prev, [activeIdx]: 'mp4' }));
        } else if (ct.includes('application/json')) {
          advanceOrFail(activeIdx);
        }
      })
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        advanceOrFail(activeIdx);
      });

    return () => {
      controller.abort();
    };
  }, [kind, currentUrl, candidateIndex, advanceOrFail]);

  // HLS playback via hls.js or native Safari HLS
  useEffect(() => {
    if (kind !== 'hls' || !currentUrl) return;
    const videoEl = videoRef.current;
    if (!videoEl) return;

    const activeIdx = candidateIndex;
    let hls: Hls | null = null;
    let disposed = false;

    if (Hls.isSupported()) {
      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        manifestLoadingTimeOut: 12000,
        manifestLoadingMaxRetry: 1,
        levelLoadingTimeOut: 12000,
        levelLoadingMaxRetry: 1,
        fragLoadingTimeOut: 18000,
        fragLoadingMaxRetry: 2
      });
      hls.loadSource(currentUrl);
      hls.attachMedia(videoEl);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (!disposed) {
          videoEl.play().catch(() => {});
        }
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (!disposed && data?.fatal) {
          hls?.destroy();
          advanceOrFail(activeIdx);
        }
      });
    } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
      videoEl.src = currentUrl;
      videoEl.play().catch(() => {});
    } else {
      advanceOrFail(activeIdx);
    }

    return () => {
      disposed = true;
      if (hls) {
        hls.destroy();
      }
    };
  }, [kind, currentUrl, candidateIndex, advanceOrFail]);

  // Guard against stalled <video> streams that never load metadata
  useEffect(() => {
    if ((kind !== 'mp4' && kind !== 'hls') || !currentUrl) return;
    const videoEl = videoRef.current;
    if (!videoEl) return;

    const activeIdx = candidateIndex;
    let loaded = videoEl.readyState >= 1;
    const markLoaded = () => {
      loaded = true;
    };
    videoEl.addEventListener('loadedmetadata', markLoaded);
    videoEl.addEventListener('canplay', markLoaded);

    const timer = window.setTimeout(() => {
      if (!loaded && videoEl.readyState === 0) {
        advanceOrFail(activeIdx);
      }
    }, 16000);

    return () => {
      window.clearTimeout(timer);
      videoEl.removeEventListener('loadedmetadata', markLoaded);
      videoEl.removeEventListener('canplay', markLoaded);
    };
  }, [kind, currentUrl, candidateIndex, advanceOrFail]);

  if (!currentUrl) return null;

  if (kind === 'hls' || kind === 'mp4') {
    return (
      <video
        ref={videoRef}
        key={`${candidateIndex}:${currentUrl}`}
        src={kind === 'mp4' ? currentUrl : undefined}
        controls
        autoPlay
        playsInline
        controlsList="nodownload"
        onContextMenu={(e) => e.preventDefault()}
        onError={() => advanceOrFail(candidateIndex)}
        className="w-full h-full bg-black object-contain"
      />
    );
  }

  return (
    <iframe
      key={`${candidateIndex}:${currentUrl}`}
      src={currentUrl}
      title={title}
      className="w-full h-full border-0"
      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
      allowFullScreen
      referrerPolicy="strict-origin-when-cross-origin"
      onError={() => advanceOrFail(candidateIndex)}
    />
  );
};
