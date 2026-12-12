import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import { VolumeX, Volume2, RotateCw } from 'lucide-react';

interface StreamPlayerProps {
  primarySrc: string;
  fallbackUrls?: string[];
  streamType?: 'hls' | 'mp4' | 'youtube' | 'direct' | 'tpstreams';
  title: string;
  onPlaybackError: (reason?: string) => void;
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
  const [buffering, setBuffering] = useState(true);
  const [mutedAutoplay, setMutedAutoplay] = useState(false);

  useEffect(() => {
    failedIndicesRef.current = new Set();
    setCandidateIndex(0);
    setKindOverrides({});
    setBuffering(true);
    setMutedAutoplay(false);
  }, [candidates]);

  const currentUrl = candidates[candidateIndex] || '';
  const detectedKind = detectStreamKind(currentUrl, streamType);
  const kind: RenderKind = kindOverrides[candidateIndex] || detectedKind;

  const advanceOrFail = useCallback(
    (indexToAdvance: number, reason?: string) => {
      if (failedIndicesRef.current.has(indexToAdvance)) return;
      failedIndicesRef.current.add(indexToAdvance);
      if (indexToAdvance + 1 < candidates.length) {
        setBuffering(true);
        setCandidateIndex(indexToAdvance + 1);
      } else {
        setBuffering(false);
        onPlaybackErrorRef.current(reason);
      }
    },
    [candidates.length]
  );

  const attemptVideoPlay = useCallback((videoEl: HTMLVideoElement) => {
    const playPromise = videoEl.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch((err: any) => {
        if (err?.name === 'NotAllowedError' && !videoEl.muted) {
          videoEl.muted = true;
          setMutedAutoplay(true);
          videoEl.play().catch(() => {});
        }
      });
    }
  }, []);

  // Preflight same-origin /api/stream-proxy URLs when type is unclear or before iframe render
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
          advanceOrFail(activeIdx, `Stream returned HTTP ${res.status}.`);
          return;
        }
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        controller.abort();
        if (ct.includes('mpegurl')) {
          setKindOverrides((prev) => ({ ...prev, [activeIdx]: 'hls' }));
        } else if (ct.startsWith('video/')) {
          setKindOverrides((prev) => ({ ...prev, [activeIdx]: 'mp4' }));
        } else if (ct.includes('application/json') || ct.startsWith('text/plain') || ct.includes('text/html')) {
          advanceOrFail(activeIdx, 'Stream source is unavailable or expired.');
        } else {
          setBuffering(false);
        }
      })
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        advanceOrFail(activeIdx, 'Failed to reach stream source.');
      });

    return () => {
      controller.abort();
    };
  }, [kind, currentUrl, candidateIndex, advanceOrFail]);

  // Clear spinner safely for direct external embeds (e.g. YouTube live embeds)
  useEffect(() => {
    if (!currentUrl || kind !== 'iframe' || currentUrl.startsWith('/api/stream-proxy')) return;
    const timer = window.setTimeout(() => {
      setBuffering(false);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [kind, currentUrl]);

  // HLS playback via hls.js or native Safari HLS
  useEffect(() => {
    if (kind !== 'hls' || !currentUrl) return;
    const videoEl = videoRef.current;
    if (!videoEl) return;

    const activeIdx = candidateIndex;
    let hls: Hls | null = null;
    let disposed = false;
    let recoveredMedia = false;
    let recoveredNetwork = false;

    setBuffering(true);

    if (Hls.isSupported()) {
      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        liveSyncDurationCount: 3,
        liveMaxLatencyDurationCount: 10,
        manifestLoadingTimeOut: 12000,
        manifestLoadingMaxRetry: 2,
        levelLoadingTimeOut: 12000,
        levelLoadingMaxRetry: 2,
        fragLoadingTimeOut: 18000,
        fragLoadingMaxRetry: 2
      });
      hls.loadSource(currentUrl);
      hls.attachMedia(videoEl);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (!disposed) {
          setBuffering(false);
          attemptVideoPlay(videoEl);
        }
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (disposed || !data?.fatal) return;

        const httpStatus = data?.response?.code;
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recoveredMedia) {
          recoveredMedia = true;
          hls?.recoverMediaError();
          return;
        }
        if (
          data.type === Hls.ErrorTypes.NETWORK_ERROR &&
          !recoveredNetwork &&
          (!httpStatus || (httpStatus >= 500 && httpStatus < 600))
        ) {
          recoveredNetwork = true;
          hls?.startLoad();
          return;
        }

        hls?.destroy();
        advanceOrFail(
          activeIdx,
          httpStatus ? `Stream source returned HTTP ${httpStatus}.` : 'Failed to initialize HLS stream.'
        );
      });
    } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
      videoEl.src = currentUrl;
      attemptVideoPlay(videoEl);
    } else {
      advanceOrFail(activeIdx, 'HLS playback is not supported in this browser.');
    }

    return () => {
      disposed = true;
      if (hls) {
        hls.destroy();
      }
    };
  }, [kind, currentUrl, candidateIndex, advanceOrFail, attemptVideoPlay]);

  // Guard against stalled <video> streams that never load metadata
  useEffect(() => {
    if ((kind !== 'mp4' && kind !== 'hls') || !currentUrl) return;
    const videoEl = videoRef.current;
    if (!videoEl) return;

    const activeIdx = candidateIndex;
    let loaded = videoEl.readyState >= 1;
    if (loaded) {
      setBuffering(false);
    }

    const markLoaded = () => {
      loaded = true;
      setBuffering(false);
    };
    const onWaiting = () => setBuffering(true);
    const onPlaying = () => setBuffering(false);

    videoEl.addEventListener('loadedmetadata', markLoaded);
    videoEl.addEventListener('canplay', markLoaded);
    videoEl.addEventListener('playing', onPlaying);
    videoEl.addEventListener('waiting', onWaiting);

    const timer = window.setTimeout(() => {
      if (!loaded && videoEl.readyState === 0) {
        advanceOrFail(activeIdx, 'Stream initialization timed out.');
      }
    }, 15000);

    return () => {
      window.clearTimeout(timer);
      videoEl.removeEventListener('loadedmetadata', markLoaded);
      videoEl.removeEventListener('canplay', markLoaded);
      videoEl.removeEventListener('playing', onPlaying);
      videoEl.removeEventListener('waiting', onWaiting);
    };
  }, [kind, currentUrl, candidateIndex, advanceOrFail]);

  // Trigger autoplay fallback cleanly for MP4 sources as well
  useEffect(() => {
    if (kind !== 'mp4' || !currentUrl) return;
    const videoEl = videoRef.current;
    if (!videoEl) return;
    setBuffering(true);
    const handleCanPlay = () => {
      setBuffering(false);
      attemptVideoPlay(videoEl);
    };
    videoEl.addEventListener('canplay', handleCanPlay);
    return () => {
      videoEl.removeEventListener('canplay', handleCanPlay);
    };
  }, [kind, currentUrl, candidateIndex, attemptVideoPlay]);

  if (!currentUrl) return null;

  return (
    <div className="relative w-full h-full bg-black">
      {kind === 'hls' || kind === 'mp4' ? (
        <video
          ref={videoRef}
          key={`${candidateIndex}:${currentUrl}`}
          src={kind === 'mp4' ? currentUrl : undefined}
          controls
          autoPlay
          playsInline
          controlsList="nodownload"
          onContextMenu={(e) => e.preventDefault()}
          onError={() => advanceOrFail(candidateIndex, 'Video stream failed to load.')}
          className="w-full h-full bg-black object-contain"
        />
      ) : (
        <iframe
          key={`${candidateIndex}:${currentUrl}`}
          src={currentUrl}
          title={title}
          className="w-full h-full border-0"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          onLoad={() => setBuffering(false)}
          onError={() => advanceOrFail(candidateIndex, 'Embedded video player failed to load.')}
        />
      )}

      {/* Subtle Loading / Buffering Overlay */}
      {buffering && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/45">
          <div className="w-8 h-8 border-2 border-white/25 border-t-amber-400 rounded-full animate-spin" />
          <span className="text-[11px] font-medium text-zinc-200 px-3 py-1 rounded-lg bg-black/70 border border-white/10">
            {candidateIndex > 0
              ? `Trying backup stream (${candidateIndex + 1}/${candidates.length})...`
              : 'Initializing stream...'}
          </span>
        </div>
      )}

      {/* Unmute Prompt if browser blocked unmuted autoplay */}
      {mutedAutoplay && (kind === 'hls' || kind === 'mp4') && (
        <button
          type="button"
          onClick={() => {
            const videoEl = videoRef.current;
            if (videoEl) {
              videoEl.muted = false;
              videoEl.play().catch(() => {});
            }
            setMutedAutoplay(false);
          }}
          className="absolute top-3 left-3 z-20 px-3 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-black text-xs font-bold flex items-center gap-1.5 shadow-lg cursor-pointer transition"
        >
          <VolumeX className="w-3.5 h-3.5" />
          <span>Tap to Unmute</span>
        </button>
      )}

      {/* Manual Alternate Source Switcher when multiple stream candidates exist */}
      {candidates.length > 1 && (
        <button
          type="button"
          onClick={() => {
            const nextIdx = (candidateIndex + 1) % candidates.length;
            failedIndicesRef.current.delete(nextIdx);
            setBuffering(true);
            setCandidateIndex(nextIdx);
          }}
          className="absolute top-3 right-3 z-20 px-2.5 py-1.5 rounded-xl bg-black/75 hover:bg-black text-zinc-200 border border-white/15 text-[11px] font-medium flex items-center gap-1.5 backdrop-blur-sm cursor-pointer transition"
          title="Switch to alternate video stream quality or backup source"
        >
          {mutedAutoplay ? <Volume2 className="w-3 h-3 hidden" /> : null}
          <RotateCw className="w-3 h-3 text-amber-400" />
          <span>Source {candidateIndex + 1}/{candidates.length}</span>
        </button>
      )}
    </div>
  );
};
