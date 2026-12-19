import { useCallback, useRef, useState } from 'react';
import { Pause, Play } from './icons.js';

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

interface Props { src: string; poster: string; label: string; durationMs?: number | undefined; auto?: boolean }
export function Clip({ src, poster, label, durationMs, auto = false }: Props) {
  const video = useRef<HTMLVideoElement>(null), fill = useRef<HTMLDivElement>(null), slider = useRef<HTMLInputElement>(null), frame = useRef(0);
  const [playing, setPlaying] = useState(false), [muted, setMuted] = useState(true), [at, setAt] = useState(0), [length, setLength] = useState((durationMs ?? 0) / 1000);
  const paint = useCallback(() => {
    const el = video.current;
    if (!el) return;
    const played = el.duration > 0 ? Math.min(1, el.currentTime / el.duration) : 0;
    if (fill.current) fill.current.style.transform = `scaleX(${played})`;
    // WHY: the arrow keys step from the slider's own value, so it has to follow playback or one key press jumps back to the start.
    if (slider.current) slider.current.value = String(Math.round(played * 1000));
    setAt(Math.floor(el.currentTime));
    frame.current = el.paused ? 0 : requestAnimationFrame(paint);
  }, []);
  // WHY: browsers only start a clip by themselves when it is muted, and people who ask for less motion get the still poster.
  const mount = useCallback((el: HTMLVideoElement | null) => {
    video.current = el;
    if (!el) return undefined;
    el.muted = true;
    if (auto && !matchMedia('(prefers-reduced-motion: reduce)').matches) void el.play().catch((error: unknown) => { if (!(error instanceof DOMException)) throw error; });
    return () => { cancelAnimationFrame(frame.current); el.pause(); };
  }, [auto]);
  const toggle = () => {
    const el = video.current;
    if (!el) return;
    if (el.paused) void el.play().catch((error: unknown) => { if (!(error instanceof DOMException)) throw error; }); else el.pause();
  };
  const sound = () => { const el = video.current; if (el) { el.muted = !el.muted; setMuted(el.muted); } };
  const seek = (value: number) => { const el = video.current; if (el && el.duration > 0) { el.currentTime = value / 1000 * el.duration; paint(); } };
  return (
    <div className={`clip ${playing ? 'playing' : ''}`}>
      <video ref={mount} src={src} poster={poster} playsInline loop preload="metadata" aria-label={label} onClick={toggle}
        onPlay={() => { setPlaying(true); cancelAnimationFrame(frame.current); frame.current = requestAnimationFrame(paint); }} onPause={() => { setPlaying(false); paint(); }}
        onLoadedMetadata={e => setLength(e.currentTarget.duration)} onSeeked={paint} />
      <div className="clip-bar">
        <button type="button" className="clip-play" aria-label={playing ? 'Pause clip' : 'Play clip'} onClick={toggle}>{playing ? <Pause /> : <Play />}</button>
        <div className="clip-track">
          <div className="clip-fill" ref={fill} />
          <input ref={slider} type="range" min={0} max={1000} step={1} defaultValue={0} aria-label="Clip position" aria-valuetext={`${clock(at)} of ${clock(length)}`} onChange={e => seek(Number(e.currentTarget.value))} />
        </div>
        <span className="clip-time">{clock(at)} / {clock(length)}</span>
        <button type="button" className="clip-sound" aria-pressed={!muted} onClick={sound}>{muted ? 'Sound off' : 'Sound on'}</button>
      </div>
    </div>
  );
}
