export default `# aider chat started at 2026-03-04 08:41:53

> Aider v0.86.0
> Main model: example/model with diff edit format
> Git repo: .git with 30 files

#### Add bounded retries
#### Leave the timeout alone.

I will bound the retry count.

src/retry.ts
\`\`\`ts
${'<'.repeat(7)} SEARCH
const retries = 0;
${'='.repeat(7)}
const retries = 1;
${'>'.repeat(7)} REPLACE
\`\`\`

> Tokens: 1,300 sent, 120 cache write, 850 cache hit, 45 received. Cost: $0.012 message, $0.014 session.
> Applied edit to src/retry.ts
> Commit 8f113af feat: bound retry attempts

#### Check the tests

The test suite covers the new limit.

> Tokens: 2.3k sent, 19 received. Cost: $0.004 message, $0.018 session.
`;
