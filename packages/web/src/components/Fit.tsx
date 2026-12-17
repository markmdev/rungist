import { useCallback, useState } from 'react';
import { fitWords } from '../lib/format.js';

export function Fit({ text }: { text: string }) {
  const [fitted, setFitted] = useState({ text, shown: text });
  const watch = useCallback((el: HTMLSpanElement | null) => {
    const pen = document.createElement('canvas').getContext('2d');
    if (!el || !pen) return;
    let live = true;
    const fit = () => {
      if (!live) return;
      pen.font = getComputedStyle(el).font;
      const scale = el.scrollWidth / (pen.measureText(text).width || 1);
      const shown = el.scrollWidth <= el.clientWidth ? text : fitWords(text, el.clientWidth - 1, part => pen.measureText(part).width * scale);
      setFitted(now => now.text === text && now.shown === shown ? now : { text, shown });
    };
    const resized = new ResizeObserver(fit);
    resized.observe(el);
    void document.fonts.ready.then(fit);
    return () => { live = false; resized.disconnect(); };
  }, [text]);
  return <span className="fit" ref={watch} title={text}><span>{text}</span><b aria-hidden="true">{fitted.text === text ? fitted.shown : text}</b></span>;
}
