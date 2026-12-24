import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { LANGUAGE_CODES, getLanguage, matchLanguage, negotiateLanguage, parseLanguageChoice } from '../src/i18n/languages.js';
import { msg } from '../src/i18n/text.js';
import { ADMIN_PASSWORD, ADMIN_USER, ApiClient, MEMBER_PASSWORD, MEMBER_USER, createTestContext } from './helpers/context.js';

const load = (file: string) => import(pathToFileURL(fileURLToPath(new URL(`../../web/src/i18n/${file}.ts`, import.meta.url))).href);

/** Paramètres `{nom}` d'un texte ou de ses formes plurielles. */
const params = (entry: unknown) =>
  [...new Set([...JSON.stringify(entry).matchAll(/\{(\w+)\}/g)].map((match) => match[1]))].sort();

describe('langues', () => {
  it('choisit la langue, anglais à défaut', () => {
    expect(matchLanguage('FR-ca')).toBe('fr');
    expect(negotiateLanguage(['de', 'fr'])).toBe('fr');
    expect(negotiateLanguage(['de'])).toBe('en');
    expect(negotiateLanguage(['*'])).toBeNull();
    expect(parseLanguageChoice('xx')).toBe('auto');
    expect(msg('password.tooShort', { min: 12 })('en')).toContain('12');
  });

  it('a les mêmes clés et paramètres dans toutes les langues, des deux côtés', async () => {
    const web = await load('languages');
    expect(web.LANGUAGE_CODES).toEqual(LANGUAGE_CODES);
    for (const [codes, messagesOf] of [
      [LANGUAGE_CODES, (code: string) => getLanguage(code as never).messages],
      [web.LANGUAGE_CODES, (code: string) => web.getLanguageEntry(code).messages],
    ] as Array<[string[], (code: string) => Record<string, unknown>]>) {
      const reference = messagesOf('fr');
      for (const code of codes) {
        const messages = messagesOf(code);
        expect(Object.keys(messages).sort(), code).toEqual(Object.keys(reference).sort());
        for (const key of Object.keys(reference)) expect(params(messages[key]), `${code}:${key}`).toEqual(params(reference[key]));
      }
    }
  });

  it('suit le compte, puis le navigateur', async () => {
    const context = await createTestContext();
    const member = new ApiClient(context.baseUrl);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    const admin = new ApiClient(context.baseUrl);
    await admin.login(ADMIN_USER, ADMIN_PASSWORD);
    const missing = async (client: ApiClient, accept?: string) => {
      const response = await fetch(`${context.baseUrl}/api/books/999`, {
        headers: { cookie: client.cookie, ...(accept ? { 'accept-language': accept } : {}) },
      });
      expect(response.status).toBe(404);
      return JSON.stringify(await response.json());
    };

    expect(await missing(member)).toContain('introuvable');
    expect(await missing(member, 'en')).toContain('not found');
    expect((await member.request('PATCH', '/api/auth/me', { json: { language: 'xx' } })).status).toBe(400);
    expect((await member.request('PATCH', '/api/auth/me', { json: { language: 'en' } })).status).toBe(200);
    expect(await missing(member, 'fr')).toContain('not found');
    expect(await missing(admin)).toContain('introuvable');
    expect((await admin.request('GET', '/api/auth/me')).body).toMatchObject({ language: 'auto' });
    await context.close();
  });
});

describe('formats selon la langue', () => {
  it('suit le choix du compte et revient au navigateur', async () => {
    const page = { documentElement: { lang: '' } };
    vi.stubGlobal('document', page);
    vi.stubGlobal('navigator', { languages: ['de-DE'] });
    const stored = new Map<string, string>();
    vi.stubGlobal('window', {
      addEventListener: () => undefined,
      localStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
        removeItem: (key: string) => stored.delete(key),
      },
    });
    const language = await load('language');
    const format = await import(pathToFileURL(fileURLToPath(new URL('../../web/src/format.ts', import.meta.url))).href);
    const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');

    language.startLanguageSync();
    expect(language.getLanguage()).toBe('en');
    expect(page.documentElement.lang).toBe('en');
    expect([format.formatBookCount(1), format.formatBookCount(2)].map(plain)).toEqual(['1 book', '2 books']);
    language.setLanguageChoice('fr');
    expect(page.documentElement.lang).toBe('fr');
    expect([format.formatBookCount(1), format.formatBookCount(2)].map(plain)).toEqual(['1 livre', '2 livres']);
    language.setLanguageChoice(undefined);
    expect(language.getLanguage()).toBe('en');
    expect(stored.size).toBe(0);
    vi.unstubAllGlobals();
  });
});

describe('formats de date et d’heure', () => {
  it('suit le réglage, indépendamment de la langue', async () => {
    const web = (file: string) => import(pathToFileURL(fileURLToPath(new URL(`../../web/src/${file}.ts`, import.meta.url))).href);
    const format = await web('format');
    const settings = await web('dateFormats');
    const date = new Date(2026, 11, 23, 21, 5);
    const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');

    expect(['dmy', 'mdy', 'ymd'].map((choice) => format.formatNumericDate(date, choice))).toEqual(['23/12/2026', '12/23/2026', '2026-12-23']);
    expect(plain(format.formatTime(date, '12h'))).toMatch(/^9:05/);
    expect(plain(format.formatTime(date, '24h'))).toContain('21');
    expect(format.formatPublishedDate('1965-08')).toBe('1965-08');
    settings.setDateTimeFormats({ date_format: 'dmy' });
    expect(format.formatPublishedDate('1965-08')).toBe('08/1965');
    expect(format.formatPublishedDate('vers 1965')).toBe('vers 1965');
    settings.setDateTimeFormats({ date_format: 'inconnu' });
    expect(settings.getDateFormat()).toBe('auto');
  });

  it('enregistre chaque réglage sans toucher aux autres', async () => {
    const context = await createTestContext();
    const member = new ApiClient(context.baseUrl);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    const patch = (json: Record<string, unknown>) => member.request('PATCH', '/api/auth/me', { json });
    expect((await patch({ date_format: 'ymd' })).status).toBe(200);
    expect((await patch({ time_format: '12h' })).status).toBe(200);
    expect((await member.request('GET', '/api/auth/me')).body).toMatchObject({ language: 'auto', date_format: 'ymd', time_format: '12h' });
    expect((await patch({ date_format: 'x' })).status).toBe(400);
    expect((await patch({})).status).toBe(400);
    await context.close();
  });
});
