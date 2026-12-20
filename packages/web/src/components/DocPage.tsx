import { inlineParts, SITE, SITE_PAGES } from '@rungist/core';
import type { SitePageId } from '@rungist/core';
import { Wordmark } from './Brand.js';

const inline = (text: string) => inlineParts(text).map((part, index) => part.kind === 'link' ? <a key={index} href={part.href} {...(part.href.startsWith('/') ? {} : { rel: 'noreferrer' })}>{part.text}</a> : part.kind === 'code' ? <code key={index}>{part.text}</code> : part.text);

export function SiteFooter() {
  return (
    <footer className="foot">
      <Wordmark />
      <nav aria-label="Site">
        <a href="/about">About</a><a href="/privacy">Privacy</a><a href="/contact">Contact</a><a href="/llms.txt">llms.txt</a><a href={SITE.repo} rel="noreferrer">GitHub</a>
      </nav>
    </footer>
  );
}

export function DocPage({ id }: { id: SitePageId }) {
  const page = SITE_PAGES[id];
  return (
    <main className="page"><div className="page-in doc">
      <header className="page-h"><div><h1>{page.title}</h1><p>{inline(page.lead)}</p></div></header>
      {page.sections.map(section => <section key={section.heading}><h2>{section.heading}</h2>{section.body.map(line => <p key={line}>{inline(line)}</p>)}</section>)}
      <SiteFooter />
    </div></main>
  );
}
