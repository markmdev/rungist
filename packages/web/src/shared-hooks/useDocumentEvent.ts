import { useEffect } from 'react';

export function useDocumentEvent<K extends keyof DocumentEventMap>(type: K, handler: (event: DocumentEventMap[K]) => void, active = true): void {
  useEffect(() => {
    if (!active) return;
    document.addEventListener(type, handler);
    return () => document.removeEventListener(type, handler);
  }, [type, handler, active]);
}
