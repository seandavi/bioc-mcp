import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { siteRecords, siteSubsections, splitSiteRecords } from '../../scripts/docs-index/site';
import type { DocsRecord } from '../../src/docs-index/schema';

const SITE = 'https://example.org/docs/';

describe('siteRecords', () => {
  it('maps entries to absolute-URL records', () => {
    const records = siteRecords(
      [
        { objectID: 'adr/0001.html#context', href: 'adr/0001.html#context', title: 'ADR 1', section: '', text: 'a &lt;b&gt;', crumbs: ['ADRs'] },
        { objectID: 'x.html', href: 'x.html', title: 'X &amp; Y', section: 'S', text: 'plain', crumbs: ['A', 'B'] },
      ],
      SITE,
    );
    expect(records).toEqual([
      {
        id: 'site:adr/0001.html#context',
        url: 'https://example.org/docs/adr/0001.html#context',
        title: 'ADR 1',
        section: '',
        crumbs: ['ADRs'],
        text: 'a <b>',
        source: 'adr',
      },
      {
        id: 'site:x.html',
        url: 'https://example.org/docs/x.html',
        title: 'X & Y',
        section: 'S',
        crumbs: ['A', 'B'],
        text: 'plain',
        source: 'site',
      },
    ]);
    expect('repo' in (records[0] as object)).toBe(false);
  });

  it('decodes entities in one pass', () => {
    const [record] = siteRecords([{ href: 'a.html', title: 't', section: '', text: '&amp;lt; &quot;q&quot; &#39;s&#39;', crumbs: [] }], SITE);
    expect(record?.text).toBe('&lt; "q" \'s\'');
  });

  it('treats null crumbs as empty and keeps empty text', () => {
    const [record] = siteRecords([{ href: 'a.html', title: 't', section: '', text: '', crumbs: null }], SITE);
    expect(record?.crumbs).toEqual([]);
    expect(record?.text).toBe('');
  });

  it('throws on non-array input', () => {
    expect(() => siteRecords({}, SITE)).toThrow('search.json is not an array');
  });

  it('names the entry that has no href', () => {
    expect(() =>
      siteRecords([{ href: 'a.html', title: 't', section: '', text: '' }, { title: 't', section: '', text: '' }], SITE),
    ).toThrow(/entry 1/);
  });

  it.each(['https://other.example/x', '//other.example/x', 'javascript:alert(1)', 'data:text/html,x', '../x.html', '/elsewhere.html'])(
    'rejects href %s that leaves site_url',
    (href) => {
      expect(() => siteRecords([{ href, title: 't', section: '', text: '' }], SITE)).toThrow(/entry 0 href leaves site_url/);
    },
  );

  it('throws on duplicate hrefs', () => {
    const entry = { href: 'a.html', title: 't', section: '', text: '' };
    expect(() => siteRecords([entry, entry], SITE)).toThrow('Duplicate docs record id: site:a.html');
  });
});

const PAGE_HTML = `
<section id="early" class="level3"><h3 class="anchored" data-anchor-id="early">Before any h2</h3></section>
<section id="one" class="level2">
<h2 class="anchored" data-anchor-id="one">One</h2>
<p>intro</p>
<section id="one-a" class="level3 unnumbered">
<h3 class="anchored" data-anchor-id="one-a"><code>x</code> &amp; <a href="#y">y</a></h3>

<p>First <strong>body</strong> line, e.g.&nbsp;this &#8594; that</p>
<p>second</p>
</section>
<section id="one-b" class="level3">
<h3 class="anchored" data-anchor-id="one-b">Plain  heading</h3>
<section id="one-b-x" class="level4">
<h4 class="anchored">Nested h4</h4>
<p>inside the h4</p>
</section>
</section>
</section>
<section id="two" class="level2">
<h2 class="anchored" data-anchor-id="two">Two</h2>
<section id="two-a" class="level3"><h3>Only child</h3><p>child text</p></section>
</section>`;

const FIXTURES = join(import.meta.dirname, '..', 'fixtures');

describe('siteSubsections', () => {
  it('keys level-3 sections by their enclosing h2, in order, and omits those before the first h2', () => {
    const result = siteSubsections(PAGE_HTML);
    expect([...result.keys()]).toEqual(['one', 'two']);
    expect(result.get('one')).toEqual({
      heading: 'One',
      subsections: [
        { id: 'one-a', heading: 'x & y', firstLine: 'First body line, e.g. this \u2192 that' },
        { id: 'one-b', heading: 'Plain heading', firstLine: null },
      ],
    });
    expect(result.get('two')).toEqual({ heading: 'Two', subsections: [{ id: 'two-a', heading: 'Only child', firstLine: 'child text' }] });
  });

  it('finds the 7 runbooks of the operations.html fixture', () => {
    const html = readFileSync(join(FIXTURES, 'docs', 'seandavi.github.io', 'bioc-infrastructure', 'operations.html'), 'utf8');
    expect(siteSubsections(html).get('runbooks')?.subsections.map((s) => s.id)).toEqual([
      'deploy-worker',
      'rollback-worker',
      'rollback-site',
      'failed-sync',
      'purge',
      'yank',
      'rollback-dns',
    ]);
  });
});

describe('splitSiteRecords', () => {
  const parent: DocsRecord = {
    id: 'site:p.html#one',
    url: 'https://example.org/docs/p.html#one',
    title: 'Page',
    section: 'One',
    crumbs: ['Top'],
    text: 'One\nintro\nA\nalpha\nB\nbeta\nA',
    source: 'adr',
  };
  const pageLevel: DocsRecord = { ...parent, id: 'site:p.html', url: 'https://example.org/docs/p.html', section: '', crumbs: [] };
  const other: DocsRecord = { ...parent, id: 'site:q.html#x', url: 'https://example.org/docs/q.html#x' };
  const page = (subsections: { id: string; heading: string; firstLine?: string | null }[], heading = 'One') =>
    new Map([['p.html', new Map([['one', { heading, subsections: subsections.map((s) => ({ firstLine: null, ...s })) }]])]]);
  const byPage = page([
    { id: 'one-a', heading: 'A' },
    { id: 'one-b', heading: 'B' },
  ]);
  const split = (records: DocsRecord[], sections: ReturnType<typeof page>) => {
    const warnings: string[] = [];
    return { records: splitSiteRecords(records, sections, SITE, (m) => warnings.push(m)), warnings };
  };

  it('splits a parent into its intro and one record per subsection', () => {
    const { records: result, warnings } = split([parent], byPage);
    expect(warnings).toEqual([]);
    expect(result).toEqual([
      { ...parent, text: 'One\nintro' },
      {
        id: 'site:p.html#one-a',
        url: 'https://example.org/docs/p.html#one-a',
        title: 'Page',
        section: 'A',
        crumbs: ['Top', 'One'],
        text: 'A\nalpha',
        source: 'adr',
      },
      {
        id: 'site:p.html#one-b',
        url: 'https://example.org/docs/p.html#one-b',
        title: 'Page',
        section: 'B',
        crumbs: ['Top', 'One'],
        text: 'B\nbeta\nA',
        source: 'adr',
      },
    ]);
    expect('repo' in (result[1] as object)).toBe(false);
  });

  it('passes through page-level records and records without subsections', () => {
    const { records: result } = split([pageLevel, other], byPage);
    expect(result[0]).toBe(pageLevel);
    expect(result[1]).toBe(other);
  });

  it('does not reuse a heading line that sits before the previous cut', () => {
    const { records: result } = split(
      [parent],
      page([
        { id: 'a1', heading: 'A' },
        { id: 'a2', heading: 'A' },
      ]),
    );
    expect(result.map((r) => r.text)).toEqual(['One\nintro', 'A\nalpha\nB\nbeta', 'A']);
  });

  it("does not cut at the parent's own heading line", () => {
    const summary: DocsRecord = { ...parent, id: 'site:p.html#one', section: 'Summary', text: 'Summary\nintro\nSummary\ndetail' };
    const { records: result } = split([summary], page([{ id: 'summary-1', heading: 'Summary' }], 'Summary'));
    expect(result.map((r) => r.text)).toEqual(['Summary\nintro', 'Summary\ndetail']);
  });

  it('cuts at the first body line when search.json has no heading lines (empty section, as for ADRs)', () => {
    const headless: DocsRecord = { ...parent, section: '', text: 'intro\n\n\nalpha\nmore\n\nbeta' };
    const { records: result, warnings } = split(
      [headless],
      page([
        { id: 'one-a', heading: 'A', firstLine: 'alpha' },
        { id: 'one-b', heading: 'B', firstLine: 'beta' },
      ]),
    );
    expect(warnings).toEqual([]);
    expect(result.map((r) => [r.id, r.section, r.crumbs, r.text])).toEqual([
      ['site:p.html#one', '', ['Top'], 'intro'],
      ['site:p.html#one-a', 'A', ['Top', 'One'], 'alpha\nmore'],
      ['site:p.html#one-b', 'B', ['Top', 'One'], 'beta'],
    ]);
  });

  it('never matches a heading in headless text, where a content line could equal it', () => {
    const headless: DocsRecord = { ...parent, section: '', text: 'A\nintro\nalpha' };
    const { records: result } = split([headless], page([{ id: 'one-a', heading: 'A', firstLine: 'alpha' }]));
    expect(result.map((r) => r.text)).toEqual(['A\nintro', 'alpha']);
  });

  it('falls back to the first body line when a headed text lacks a heading line', () => {
    const { records: result, warnings } = split(
      [parent],
      page([
        { id: 'one-a', heading: 'A' },
        { id: 'one-b', heading: 'Renamed', firstLine: 'beta' },
      ]),
    );
    expect(warnings).toEqual([]);
    expect(result.map((r) => r.text)).toEqual(['One\nintro', 'A\nalpha\nB', 'beta\nA']);
  });

  it('keeps the record whole and warns, naming the record and subsection, when no anchor is found', () => {
    const { records: result, warnings } = split([parent, other], page([{ id: 'zzz', heading: 'Nowhere', firstLine: 'nothing' }]));
    expect(result).toEqual([parent, other]);
    expect(result[0]).toBe(parent);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^site:p\.html#one: kept whole; subsection #zzz \("Nowhere"\) not found/);
    expect(warnings[0]).toContain('"Nowhere" or "nothing"');
    expect(warnings[0]).toMatch(/re-record both with npm run docs:record/);
  });

  // Verbatim from the live site (Quarto 1.11.9, 2026-12-17): ADR 0020's Decision section, the first
  // h2 with h3s inside on a page whose search.json entries carry no heading lines (issue #90).
  it('splits the live ADR 0020 Decision section at its five h3s', () => {
    const shapes = join(FIXTURES, 'docs-shapes');
    const html = readFileSync(join(shapes, 'adr-0020-decision.html'), 'utf8');
    const search: unknown = JSON.parse(readFileSync(join(shapes, 'adr-0020-decision.search.json'), 'utf8'));
    const pageHref = 'adr/0020-bytes-bypass-the-worker-one-ingest-path-provenance-per-producer.html';
    const flat = siteRecords(search, SITE);
    expect(flat[0]!.section).toBe('');
    expect(flat[0]!.text).not.toContain('Workers decide; they never carry large bytes');

    const warnings: string[] = [];
    const result = splitSiteRecords(flat, new Map([[pageHref, siteSubsections(html)]]), SITE, (m) => warnings.push(m));
    expect(warnings).toEqual([]);
    expect(result.map((r) => r.id.split('#')[1])).toEqual([
      'decision',
      'workers-decide-they-never-carry-large-bytes',
      'one-ingest-path-entered-two-ways',
      'the-byte-layer-is-shared-provenance-is-per-producer',
      'the-mover-is-a-command-line-tool-that-github-actions-runs',
      'cloudflare-decides-when-github-runs-it',
    ]);
    expect(result[0]!.text).toBe('');
    expect(result[1]).toMatchObject({
      section: 'Workers decide; they never carry large bytes',
      crumbs: [...flat[0]!.crumbs, 'Decision'],
    });
    expect(result[1]!.text).toMatch(/^The registry Worker is the control plane\..* in the mover\.$/);
    expect(result[2]!.text.startsWith('Declare. A declaration names the package')).toBe(true);
    expect(result[5]!.text.startsWith('Workflows that have to run promptly are triggered by workflow_dispatch')).toBe(true);
    // Nothing is lost: the pieces put back together are the original text, blank lines aside.
    const squashLines = (text: string) => text.split('\n').filter((l) => l.trim() !== '');
    expect(result.flatMap((r) => squashLines(r.text))).toEqual(squashLines(flat[0]!.text));
  });
});
