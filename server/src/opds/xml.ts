import path from 'node:path';
import { FORMATS } from '../formats.js';
import { formatSeriesIndex } from '../lib/slug.js';
import type { BookRecord } from '../repos/books.js';

export const OPDS_NAV_TYPE = 'application/atom+xml;profile=opds-catalog;kind=navigation';
export const OPDS_ACQ_TYPE = 'application/atom+xml;profile=opds-catalog;kind=acquisition';
export const OPENSEARCH_TYPE = 'application/opensearchdescription+xml';

const ATOM_NS = 'http://www.w3.org/2005/Atom';
const OPDS_NS = 'http://opds-spec.org/2010/catalog';
const DC_NS = 'http://purl.org/dc/terms/';

const INVALID_XML_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

/** Échappe tout texte ou valeur d'attribut destiné à un document XML. */
export function escapeXml(value: string): string {
  return value
    .replace(INVALID_XML_CHARS, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Convertit une date SQLite (`YYYY-MM-DD HH:MM:SS`) ou ISO en date ISO 8601 UTC (`YYYY-MM-DDTHH:MM:SSZ`). */
export function toAtomDate(raw: string | null | undefined): string {
  if (raw) {
    const trimmed = raw.trim();
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(trimmed)) {
      const normalized = `${trimmed.replace(' ', 'T').replace(/\.\d+$/, '')}Z`;
      if (!Number.isNaN(Date.parse(normalized))) return normalized;
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString().replace(/\.\d{3}Z$/, 'Z');
  }
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Convertit une date SQLite ou ISO en date HTTP (IMF-fixdate) pour `Last-Modified`. */
export function toHttpDate(raw: string | null | undefined): string {
  return new Date(toAtomDate(raw)).toUTCString();
}

/** Retourne le type MIME d'une couverture d'après son extension réelle sur disque. */
export function coverMimeType(coverPath: string): string {
  const ext = path.extname(coverPath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

/** Construit le titre lisible d'une entrée de livre (`Série 03 — Titre` ou `Titre`). */
export function formatBookEntryTitle(book: BookRecord): string {
  if (!book.series) return book.title;
  const index =
    book.series_index !== null && Number.isFinite(book.series_index)
      ? ` ${formatSeriesIndex(book.series_index)}`
      : '';
  return `${book.series}${index} — ${book.title}`;
}

function formatIssuedDate(raw: string): string {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  return trimmed;
}

export interface NavigationEntry {
  id: string;
  title: string;
  updated: string;
  content: string;
  href: string;
  kind: 'navigation' | 'acquisition';
}

export interface NavigationFeedInput {
  id: string;
  title: string;
  updated: string;
  selfHref: string;
  entries: NavigationEntry[];
}

export interface AcquisitionFeedInput {
  id: string;
  title: string;
  updated: string;
  selfHref: string;
  nextHref?: string;
  prevHref?: string;
  books: BookRecord[];
  /** Date de la demande d'envoi de chaque livre, pour KOReader seulement (`renderSendMark`). */
  sends?: ReadonlyMap<number, number>;
}

function renderFeedHead(
  id: string,
  title: string,
  updated: string,
  selfHref: string,
  selfType: string,
  extraLinks: string[] = [],
): string[] {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<feed xmlns="${ATOM_NS}" xmlns:opds="${OPDS_NS}" xmlns:dc="${DC_NS}">`,
    `  <id>${escapeXml(id)}</id>`,
    `  <title>${escapeXml(title)}</title>`,
    `  <updated>${escapeXml(toAtomDate(updated))}</updated>`,
    `  <link rel="self" href="${escapeXml(selfHref)}" type="${selfType}"/>`,
    `  <link rel="start" href="/opds/" type="${OPDS_NAV_TYPE}"/>`,
    `  <link rel="search" href="/opds/opensearch.xml" type="${OPENSEARCH_TYPE}"/>`,
    ...extraLinks,
  ];
}

export function renderNavigationFeed(input: NavigationFeedInput): string {
  const lines = renderFeedHead(input.id, input.title, input.updated, input.selfHref, OPDS_NAV_TYPE);
  for (const entry of input.entries) {
    const linkType = entry.kind === 'navigation' ? OPDS_NAV_TYPE : OPDS_ACQ_TYPE;
    lines.push(
      '  <entry>',
      `    <title>${escapeXml(entry.title)}</title>`,
      `    <id>${escapeXml(entry.id)}</id>`,
      `    <updated>${escapeXml(toAtomDate(entry.updated))}</updated>`,
      `    <content type="text">${escapeXml(entry.content)}</content>`,
      `    <link rel="subsection" href="${escapeXml(entry.href)}" type="${linkType}"/>`,
      '  </entry>',
    );
  }
  lines.push('</feed>', '');
  return lines.join('\n');
}

/**
 * Repère d'un envoi. La synchronisation de KOReader retient la première adresse d'acquisition du dernier livre pris, et s'arrête
 * dès qu'elle la revoit : un livre renvoyé serait sauté, et les suivants avec. Cette adresse-ci change à chaque envoi. Rien ne
 * la télécharge : KOReader ignore un type qu'il ne sait pas ouvrir, et prend le lien suivant. L'adresse du livre, elle, ne
 * change jamais : le module y lit son identifiant (docs/SPEC-DOUBLON.md).
 */
function renderSendMark(bookId: number, queuedAt: number): string {
  return `    <link rel="http://opds-spec.org/acquisition" href="/opds/send/${bookId}-${queuedAt}" type="application/x-elzevir-send"/>`;
}

function renderBookEntry(book: BookRecord, queuedAt: number | undefined): string[] {
  const lines = [
    '  <entry>',
    `    <title>${escapeXml(formatBookEntryTitle(book))}</title>`,
    `    <id>urn:elzevir:book:${book.id}</id>`,
    `    <updated>${escapeXml(toAtomDate(book.updated_at))}</updated>`,
  ];
  for (const author of book.authors) {
    const display = (author.file_as?.trim() || author.name?.trim() || '').trim();
    if (display) lines.push(`    <author><name>${escapeXml(display)}</name></author>`);
  }
  if (book.language) lines.push(`    <dc:language>${escapeXml(book.language)}</dc:language>`);
  if (book.publisher) lines.push(`    <dc:publisher>${escapeXml(book.publisher)}</dc:publisher>`);
  if (book.isbn) lines.push(`    <dc:identifier>${escapeXml(`urn:isbn:${book.isbn}`)}</dc:identifier>`);
  if (book.published_date) lines.push(`    <dc:issued>${escapeXml(formatIssuedDate(book.published_date))}</dc:issued>`);
  if (book.series) {
    const escapedSeries = escapeXml(book.series);
    lines.push(`    <category term="${escapedSeries}" label="${escapedSeries}"/>`);
  }
  if (book.description && book.description.trim().length > 0) {
    lines.push(`    <summary type="text">${escapeXml(book.description.trim())}</summary>`);
  }
  if (book.cover_path) {
    const coverType = coverMimeType(book.cover_path);
    lines.push(
      `    <link rel="http://opds-spec.org/image" href="/opds/cover/${book.id}" type="${coverType}"/>`,
      `    <link rel="http://opds-spec.org/image/thumbnail" href="/opds/cover/${book.id}" type="${coverType}"/>`,
    );
  }
  if (queuedAt !== undefined) lines.push(renderSendMark(book.id, queuedAt));
  lines.push(
    `    <link rel="http://opds-spec.org/acquisition" href="/opds/download/${book.id}.${book.format}" type="${FORMATS[book.format].mime}" length="${book.file_size}"/>`,
    '  </entry>',
  );
  return lines;
}

export function renderAcquisitionFeed(input: AcquisitionFeedInput): string {
  const extraLinks: string[] = [];
  if (input.prevHref) {
    extraLinks.push(`  <link rel="previous" type="${OPDS_ACQ_TYPE}" href="${escapeXml(input.prevHref)}"/>`);
  }
  if (input.nextHref) {
    extraLinks.push(`  <link rel="next" type="${OPDS_ACQ_TYPE}" href="${escapeXml(input.nextHref)}"/>`);
  }
  const lines = renderFeedHead(input.id, input.title, input.updated, input.selfHref, OPDS_ACQ_TYPE, extraLinks);
  for (const book of input.books) {
    lines.push(...renderBookEntry(book, input.sends?.get(book.id)));
  }
  lines.push('</feed>', '');
  return lines.join('\n');
}

export function renderOpenSearchXml(description: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">',
    '  <ShortName>Elzevir</ShortName>',
    `  <Description>${escapeXml(description)}</Description>`,
    '  <InputEncoding>UTF-8</InputEncoding>',
    '  <OutputEncoding>UTF-8</OutputEncoding>',
    '  <Url type="application/atom+xml" template="/opds/search?q={searchTerms}"/>',
    '</OpenSearchDescription>',
    '',
  ].join('\n');
}
