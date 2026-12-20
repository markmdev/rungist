import { agentPrompt } from '@rungist/core';
import { useState } from 'react';
import { Caret } from './icons.js';

export function AgentCard({ startOpen, onCopy }: { startOpen: boolean; onCopy: (text: string, toast: string) => void }) {
  const [open, setOpen] = useState(startOpen);
  const prompt = agentPrompt(location.origin);
  return (
    <div className={`agent ${open ? '' : 'shut'}`}>
      <button className="agent-h" aria-expanded={open} onClick={() => setOpen(!open)}><b>Let Codex or Claude Code publish every run</b><Caret /></button>
      {open && (
        <div className="agent-b">
          <p>Free and open source. One line teaches your agent the rest:</p>
          <div className="snip">{prompt}</div>
          <div className="agent-f"><span className="agents-for">Codex · Claude Code · <a href="/llms.txt">llms.txt</a></span><button className="btn solid sm" onClick={() => onCopy(prompt, 'Prompt copied. Paste it into your agent.')}>Copy agent prompt</button></div>
        </div>
      )}
    </div>
  );
}
