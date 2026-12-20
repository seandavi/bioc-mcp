import * as z from 'zod';
import type { DocsRecord } from '../../src/docs-index/schema';

const SearchEntrySchema = z.looseObject({
  href: z.string().min(1),
  title: z.string(),
  section: z.string(),
  text: z.string(),
  crumbs: z.array(z.string()).nullish(),
});

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', '#39': "'" };

/** One pass, so `&amp;lt;` becomes `&lt;`, not `<`. */
function decode(value: string): string {
  return value.replace(/&(lt|gt|amp|quot|#39);/g, (_match, name: string) => ENTITIES[name] as string);
}

/** Quarto search.json → records. Throws Error naming the first entry that does not parse. */
export function siteRecords(searchJson: unknown, siteUrl: string): DocsRecord[] {
  if (!Array.isArray(searchJson)) throw new Error('search.json is not an array');
  const base = new URL(siteUrl);
  const seen = new Set<string>();
  return searchJson.map((raw: unknown, index) => {
    const parsed = SearchEntrySchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error(`search.json entry ${index} is not valid: ${z.prettifyError(parsed.error)}`);
    }
    const entry = parsed.data;
    const id = `site:${entry.href}`;
    if (seen.has(id)) throw new Error(`Duplicate docs record id: ${id}`);
    seen.add(id);
    const url = new URL(entry.href, siteUrl);
    if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
      throw new Error(`search.json entry ${index} href leaves site_url: ${entry.href}`);
    }
    return {
      id,
      url: url.href,
      title: decode(entry.title),
      section: decode(entry.section),
      crumbs: (entry.crumbs ?? []).map(decode),
      text: decode(entry.text),
      source: entry.href.startsWith('adr/') ? 'adr' : 'site',
    };
  });
}

/** A level-3 section of a rendered Quarto page: its id (the URL fragment), heading and first body line. */
export interface SiteSubsection {
  id: string;
  heading: string; // tags stripped, entities decoded, whitespace collapsed, trimmed
  /**
   * The first non-empty line of the section's own content (before any nested section), with headings
   * removed, tags stripped, entities decoded and whitespace collapsed; null when it has none.
   * Quarto's search.json text is the section's text content, so this line is in it even when Quarto
   * leaves the heading lines out (pages whose title is a `#` heading, like the ADRs).
   */
  firstLine: string | null;
}

/** A level-2 section of a rendered Quarto page that has level-3 sections. */
export interface SiteSection {
  heading: string; // as SiteSubsection.heading
  subsections: SiteSubsection[];
}

const SECTION_HEADING = /<section id="([^"]+)" class="level([23])\b[^"]*"[^>]*>\s*<h\2\b[^>]*>([\s\S]*?)<\/h\2>/g;
const NEXT_SECTION = /<\/?section\b/;
const HEADING_ELEMENT = /<h([1-6])\b[^>]*>[\s\S]*?<\/h\1>/g;

const squash = (line: string) => line.replace(/\s+/g, ' ').trim();
/** Page HTML text → text as search.json has it: one pass, also &nbsp; and numeric references. */
function decodeHtml(value: string): string {
  return value.replace(/&(lt|gt|amp|quot|nbsp|#\d+|#x[0-9a-fA-F]+);/g, (match, name: string) => {
    if (name === 'nbsp') return '\u00a0';
    if (name.startsWith('#')) {
      const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[name] as string;
  });
}
const plain = (html: string) => squash(decodeHtml(html.replace(/<[^>]*>/g, '')));

/** First non-empty text line of html up to its first <section> or </section>, headings removed. */
function firstBodyLine(html: string): string | null {
  const end = html.search(NEXT_SECTION);
  const body = (end === -1 ? html : html.slice(0, end)).replace(HEADING_ELEMENT, '');
  for (const line of body.split('\n')) {
    const text = plain(line);
    if (text !== '') return text;
  }
  return null;
}

/**
 * Level-2 sections of one rendered Quarto page that contain level-3 sections, keyed by the h2's id,
 * with the level-3 sections in document order. Level-3 sections before the first level-2 section
 * are omitted.
 */
export function siteSubsections(html: string): Map<string, SiteSection> {
  const byParent = new Map<string, SiteSection>();
  let parent: { id: string; heading: string } | undefined;
  for (const match of html.matchAll(SECTION_HEADING)) {
    const id = match[1]!;
    const level = match[2]!;
    const heading = plain(match[3]!);
    if (level === '2') {
      parent = { id, heading };
      continue;
    }
    if (parent === undefined) continue;
    const sub: SiteSubsection = { id, heading, firstLine: firstBodyLine(html.slice(match.index + match[0].length)) };
    const section = byParent.get(parent.id);
    if (section) section.subsections.push(sub);
    else byParent.set(parent.id, { heading: parent.heading, subsections: [sub] });
  }
  return byParent;
}

/**
 * Splits each site record whose href has a fragment at the level-3 sections Quarto rendered inside
 * that h2 section. sectionsByPage is keyed by page href (the part before '#'). Records without
 * subsections pass through unchanged. Output order: each parent, then its subsections in document order.
 *
 * Quarto's search.json text comes in two shapes. Usually it keeps heading lines: line 0 is the h2
 * heading (equal to the entry's section) and each h3 heading is a line; the cut for a subsection is
 * its heading line. For pages whose title is a `#` heading (the ADRs) the entry's section is empty
 * and there are no heading lines at all; the cut is then the subsection's first body line. In the
 * headed shape the first body line is the fallback when a heading line is missing. Each cut is
 * searched for after the previous one (and after line 0 in the headed shape).
 *
 * When a subsection has no cut, the record is kept whole, so no text is lost, and warn is called
 * with the record id and the subsection (search.json and the page HTML may come from different
 * deploys, or Quarto changed its text). The record is then searchable at h2 granularity only.
 */
export function splitSiteRecords(
  records: DocsRecord[],
  sectionsByPage: ReadonlyMap<string, ReadonlyMap<string, SiteSection>>,
  siteUrl: string,
  warn: (message: string) => void,
): DocsRecord[] {
  return records.flatMap((record) => {
    if (record.source === 'repo') return [record];
    const [page, fragment] = record.id.slice('site:'.length).split('#') as [string, string | undefined];
    if (fragment === undefined) return [record];
    const section = sectionsByPage.get(page)?.get(fragment);
    if (!section || section.subsections.length === 0) return [record];

    const lines = record.text.split('\n').map(squash);
    const headed = record.section !== '' && lines[0] === squash(record.section);
    const cuts: number[] = [];
    let from = headed ? 1 : 0;
    for (const sub of section.subsections) {
      const anchors = [...(headed ? [sub.heading] : []), ...(sub.firstLine === null ? [] : [sub.firstLine])];
      let at = -1;
      for (const anchor of anchors) {
        at = lines.findIndex((line, i) => i >= from && line === anchor);
        if (at !== -1) break;
      }
      if (at === -1) {
        warn(
          `${record.id}: kept whole; subsection #${sub.id} ("${sub.heading}") not found in its search.json text ` +
            `(looked for ${anchors.map((a) => JSON.stringify(a)).join(' or ') || 'nothing: it has no text'}). ` +
            'search.json and the page HTML may come from different site deploys; re-run, or re-record both with npm run docs:record',
        );
        return [record];
      }
      cuts.push(at);
      from = at + 1;
    }
    const raw = record.text.split('\n');
    const parent: DocsRecord = { ...record, text: raw.slice(0, cuts[0]).join('\n').trim() };
    const children = section.subsections.map((sub, k): DocsRecord => ({
      ...record,
      id: `site:${page}#${sub.id}`,
      url: new URL(`${page}#${sub.id}`, siteUrl).href,
      section: sub.heading,
      crumbs: [...record.crumbs, record.section || section.heading],
      text: raw.slice(cuts[k], cuts[k + 1]).join('\n').trim(),
    }));
    return [parent, ...children];
  });
}
