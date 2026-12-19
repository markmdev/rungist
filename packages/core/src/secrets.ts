export interface RedactOptions {
  repoRoot?: string;
  literalValues?: readonly string[];
  sensitiveFilenames?: readonly string[];
}

const rules: [string, string][] = [
  ['private-key', String.raw`-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)`],
  ['bearer', String.raw`\b[Bb]earer\s+[A-Za-z0-9._~+/-]{8,}={0,2}`],
  ['api-token', String.raw`\b(?:sk-(?:ant-)?|fw_|ghp_|gho_|github_pat_|xox[baprs]-|cfut_|rgm_|rgb_)[A-Za-z0-9_-]{8,}`],
  ['aws-key', String.raw`\bAKIA[0-9A-Z]{16}\b`],
  ['google-key', String.raw`\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])`],
  ['jwt', String.raw`\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+`],
  ['secret-assignment', String.raw`\b[A-Za-z0-9_]*?(?:API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY|DATABASE_URL)[A-Za-z0-9_]*=(?!\[REDACTED\])(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s"',;<>]+)`],
];

export const secretPattern = new RegExp(rules.map(([name, source]) => `(?<${name.replaceAll('-', '_')}>${source})`).join('|'), 'g');

export function scanTextForSecrets(rawText: string): { ok: boolean; rule?: string } {
  secretPattern.lastIndex = 0;
  const hit = secretPattern.exec(rawText);
  const rule = hit && rules.find(([name]) => hit.groups?.[name.replaceAll('-', '_')] !== undefined)?.[0];
  return rule ? { ok: false, rule } : { ok: true };
}

export function scrubSecrets(rawText: string, onMatch?: (rule: string) => string): { text: string; count: number } {
  let count = 0;
  const text = rawText.replace(secretPattern, (...args: unknown[]) => {
    count++;
    const groups = args.at(-1) as Record<string, string | undefined>;
    const rule = Object.keys(groups).find(k => groups[k] !== undefined)!.replaceAll('_', '-');
    return onMatch ? onMatch(rule) : '[REDACTED]';
  });
  return { text, count };
}
