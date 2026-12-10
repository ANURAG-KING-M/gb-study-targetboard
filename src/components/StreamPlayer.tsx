import React, { useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';

interface StreamPlayerProps {
  primarySrc: string;
  fallbackUrls?: string[];
  streamType?: 'hls' | 'mp4' | 'youtube' | 'direct' | 'tpstreams';
  title: string;
  onPlaybackError: () => void;
}

function detectStreamKind(url: string, hint?: StreamPlayerProps['streamType']): 'hls' | 'mp4' | 'iframe' {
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
  if (inspected.includes('.mp4') || inspected.includes('.webm') || inspected.includes('.mov')) return 'mp4';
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

  useEffect(() => {
    setCandidateIndex(0);
  }, [primarySrc, candidates]);

  const currentUrl = candidates[candidateIndex] || '';
  const kind = detectStreamKind(currentUrl, streamType);

  const advanceOrFail = () => {
    if (candidateIndex + 1 < candidates.length) {
      setCandidateIndex((idx) => idx + 1);
    } else {
      onPlaybackError();
    }
  };

  useEffect(() => {
    if (kind !== 'hls' || !currentUrl) return;
    const videoEl = videoRef.current;
    if (!videoEl) return;

    let hls: Hls | null = null;
    if (Hls.isSupported()) {
      hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true
      });
      hls.loadSource(currentUrl);
      hls.attachMedia(videoEl);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        videoEl.play().catch(() => {});
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data?.fatal) {
          hls?.destroy();
          advanceOrFail();
        }
      });
    } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
      videoEl.src = currentUrl;
      videoEl.play().catch(() => {});
    } else {
      advanceOrFail();
    }

    return () => {
      if (hls) {
        hls.destroy();
      }
    };
  }, [kind, currentUrl, candidateIndex]);

  if (!currentUrl) return null;

  if (kind === 'hls' || kind === 'mp4') {
    return (
      <video
        ref={videoRef}
        key={currentUrl}
        src={kind === 'mp4' ? currentUrl : undefined}
        controls
        autoPlay
        playsInline
        controlsList="nodownload"
        onContextMenu={(e) => e.preventDefault()}
        onError={advanceOrFail}
        className="w-full h-full bg-black object-contain"
      />
    );
  }

  return (
    <iframe
      key={currentUrl}
      src={currentUrl}
      title={title}
      className="w-full h-full border-0"
      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
      allowFullScreen
      referrerPolicy="strict-origin-when-cross-origin"
      onError={advanceOrFail}
    />
  );
};
