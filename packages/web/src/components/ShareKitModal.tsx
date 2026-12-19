import { useCallback, useRef, useState } from 'react';
import type { RunGistBundle } from '@rungist/core';
import { agentLink, badgeMarkdown, receiptName, sharePost } from '../lib/recipe.js';
import { useDocumentEvent } from '../shared-hooks/useDocumentEvent.js';
import { CopyButton } from './CopyButton.js';
import { Cross } from './icons.js';

const PNG_WIDTH = 2400, PNG_HEIGHT = 1260;

// WHY: the page's CSP allows images from this origin only, so the PNG is drawn from the served card, not from an inline copy.
async function receiptPng(src: string): Promise<Blob> {
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.src = src;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = PNG_WIDTH; canvas.height = PNG_HEIGHT;
  const pen = canvas.getContext('2d');
  if (!pen) throw new Error('Canvas is unavailable');
  pen.drawImage(image, 0, 0, PNG_WIDTH, PNG_HEIGHT);
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG encoding failed')), 'image/png'));
}
function save(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = name;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface Props { trace: RunGistBundle; traceUrl: string; onClose: () => void }
export function ShareKitModal({ trace, traceUrl, onClose }: Props) {
  const url = traceUrl.replace(/\/$/, ''), card = `${url}/card.svg`, badge = `${url}/badge.svg`;
  const [cardState, setCardState] = useState<'loading' | 'ready' | 'missing'>('loading'), [badgeShown, setBadgeShown] = useState(true);
  const [png, setPng] = useState<'idle' | 'working' | 'saved' | 'failed'>('idle');
  const dialog = useRef<HTMLDivElement>(null), first = useRef<HTMLButtonElement>(null), last = useRef<HTMLButtonElement>(null);
  const post = sharePost(trace, url);

  const opened = useCallback((box: HTMLDivElement) => {
    const before = document.activeElement;
    dialog.current = box;
    box.focus();
    return () => { dialog.current = null; if (before instanceof HTMLElement) before.focus(); };
  }, []);
  useDocumentEvent('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
    const box = dialog.current, head = first.current, tail = last.current, at = document.activeElement;
    if (e.key !== 'Tab' || !box || !head || !tail) return;
    const leaving = !box.contains(at) || (e.shiftKey ? at === head || at === box : at === tail);
    if (leaving) { e.preventDefault(); (e.shiftKey ? tail : head).focus(); }
  });

  const download = async () => {
    setPng('working');
    try { save(await receiptPng(card), receiptName(trace.title)); setPng('saved'); }
    catch (error) { if (!(error instanceof Error)) throw error; setPng('failed'); }
  };

  return (
    <div className="shk-scrim" onPointerDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="shk" role="dialog" aria-modal="true" aria-labelledby="shk-title" tabIndex={-1} ref={opened}>
        <header className="shk-h">
          <h2 id="shk-title">Share this build</h2>
          <button type="button" className="x" aria-label="Close" ref={first} onClick={onClose}><Cross /></button>
        </header>
        <div className="shk-b">
          <figure className={`shk-card ${cardState}`}>
            {cardState === 'missing'
              ? <p>The receipt card is drawn by the server from the published record. It could not be loaded just now.</p>
              : <img src={card} width={1200} height={630} alt={`Build receipt for ${trace.title}`} onLoad={() => setCardState('ready')} onError={() => setCardState('missing')} />}
          </figure>
          <div className="shk-main">
            <button type="button" className="btn solid" disabled={cardState !== 'ready' || png === 'working'} onClick={() => void download()}>
              {png === 'working' ? 'Drawing the PNG…' : png === 'saved' ? 'Saved. Download again' : 'Download PNG receipt'}
            </button>
            <CopyButton text={url} label="Copy link" done="Link copied" />
          </div>
          <p className="shk-fine" role="status">{png === 'failed' ? 'The PNG could not be drawn in this browser. The card above is still a plain SVG you can save.' : 'Drawn in your browser at 2400 × 1260, ready to attach to a post.'}</p>

          <section className="shk-item" aria-labelledby="shk-post">
            <div className="shk-item-h"><h3 id="shk-post">Post for X</h3><CopyButton text={post} label="Copy post" done="Post copied" className="btn sm" /></div>
            <p className="shk-post">{post}</p>
          </section>
          <section className="shk-item" aria-labelledby="shk-badge">
            <div className="shk-item-h"><h3 id="shk-badge">README badge</h3><CopyButton text={badgeMarkdown(url)} label="Copy badge" done="Badge copied" className="btn sm" /></div>
            {badgeShown && <img className="shk-badge" src={badge} height={20} alt="RunGist verified badge" onError={() => setBadgeShown(false)} />}
            <code className="shk-code">{badgeMarkdown(url)}</code>
          </section>
          <section className="shk-item" aria-labelledby="shk-agent">
            <div className="shk-item-h"><h3 id="shk-agent">For agents</h3><CopyButton text={agentLink(url)} label="Copy Markdown link" done="Link copied" className="btn sm" ref={last} /></div>
            <code className="shk-code">{agentLink(url)}</code>
          </section>
        </div>
      </div>
    </div>
  );
}
