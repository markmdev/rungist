import { useRef, useState } from 'react';
import type { Ref } from 'react';
import { Check, Copy } from './icons.js';

export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; }
  catch (error) { if (!(error instanceof DOMException || error instanceof TypeError)) throw error; }
  const area = document.createElement('textarea'), before = document.activeElement;
  area.value = text; area.setAttribute('readonly', ''); area.className = 'sr';
  document.body.append(area); area.select();
  const ok = document.execCommand('copy');
  area.remove();
  if (before instanceof HTMLElement) before.focus();
  return ok;
}

interface Props { text: string; label: string; done?: string; className?: string; ref?: Ref<HTMLButtonElement> }
export function CopyButton({ text, label, done = 'Copied', className = 'btn', ref }: Props) {
  const [state, setState] = useState<'idle' | 'copied' | 'blocked'>('idle');
  const reset = useRef<ReturnType<typeof setTimeout>>(undefined);
  const copy = () => {
    void copyText(text).then(ok => {
      setState(ok ? 'copied' : 'blocked');
      clearTimeout(reset.current);
      reset.current = setTimeout(() => setState('idle'), 1800);
    });
  };
  return (
    <button type="button" ref={ref} className={`${className} cpy ${state === 'idle' ? '' : state}`} onClick={copy}>
      {state === 'copied' ? <Check /> : <Copy />}
      <span aria-live="polite">{state === 'copied' ? done : state === 'blocked' ? 'Copy was blocked' : label}</span>
    </button>
  );
}
