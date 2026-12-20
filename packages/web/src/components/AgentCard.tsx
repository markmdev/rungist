import { useState } from 'react';
import { Caret } from './icons.js';

export const agentPrompt = (origin: string): string => [
  `Install the HowICooked CLI: curl -fsSL ${origin}/install.sh | sh`,
  'After each milestone, run: rungist checkpoint "<what changed>" --image <screenshot.png>',
  `When the task is done, run: rungist publish --endpoint ${origin} and give me the link.`,
].join('\n');

export function AgentCard({ startOpen, onCopy }: { startOpen: boolean; onCopy: (text: string, toast: string) => void }) {
  const [open, setOpen] = useState(startOpen);
  const prompt = agentPrompt(location.origin);
  return (
    <div className={`agent ${open ? '' : 'shut'}`}>
      <button className="agent-h" aria-expanded={open} onClick={() => setOpen(!open)}><b>Let Codex or Claude Code publish every run</b><Caret /></button>
      {open && (
        <div className="agent-b">
          <p>Free and open source. Here's the prompt:</p>
          <div className="snip">{prompt.split('\n').map(line => <span key={line} title={line}>{line}</span>)}</div>
          <div className="agent-f"><span className="agents-for">Codex · Claude Code</span><button className="btn solid sm" onClick={() => onCopy(prompt, 'Prompt copied. Paste it into your agent.')}>Copy prompt</button></div>
        </div>
      )}
    </div>
  );
}
