import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { MEMBER_PASSWORD, MEMBER_USER, ApiClient, createTestContext } from './helpers/context.js';
import { buildEpub } from './helpers/epub-fixture.js';

const web = (path: string) => new URL(`../../web/${path}`, import.meta.url);
const load = (path: string) => import(pathToFileURL(fileURLToPath(web(path))).href);

const SAFARI = (version: string) => `Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${version} Mobile/15E148 Safari/604.1`;
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15';
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';

describe('installation sur téléphone et tablette', () => {
  let module: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  beforeAll(async () => {
    module = await load('src/install/device.ts');
  });
  const detect = (userAgent: string, maxTouchPoints = 5) => module.detectDevice({ userAgent, maxTouchPoints });

  it.each([
    ['Chrome Android', ANDROID, 5, 'android', false, null],
    ['Firefox Android', 'Mozilla/5.0 (Android 15; Mobile; rv:142.0) Gecko/142.0 Firefox/142.0', 5, 'android', false, null],
    ['vue web Android', ANDROID.replace('; K)', '; K; wv)'), 5, 'android', true, null],
    ['Safari 26', SAFARI('26.1'), 5, 'iphone', false, 'bottom-right'],
    ['Safari 18', SAFARI('18.5'), 5, 'iphone', false, 'bottom'],
    ['Chrome iPhone', SAFARI('18.5').replace('Version/18.5', 'CriOS/140.0.0.0'), 5, 'iphone', false, null],
    ['Instagram', `${SAFARI('18.5').replace(/ Version.*/, '')} Mobile/15E148 Instagram 390.0.0`, 5, 'iphone', true, null],
    ['vue web iPhone', SAFARI('18.5').replace(/ Version.*/, ' Mobile/15E148'), 5, 'iphone', true, null],
    ['iPad', MAC, 5, 'ipad', false, 'top-right'],
    ['Mac', MAC, 0, 'other', false, null],
    ['Windows tactile', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36', 10, 'other', false, null],
  ])('reconnaît %s', (_, userAgent, touch, system, isEmbedded, shareButton) => {
    expect(detect(userAgent, touch)).toEqual({ system, isEmbedded, shareButton });
  });

  it('ne propose rien dans l’application, sur ordinateur, sans HTTPS, ni pendant 30 jours après « × »', () => {
    const day = 24 * 60 * 60 * 1000;
    const banner = (change: object = {}) =>
      module.bannerFor({ device: detect(ANDROID), isStandalone: false, isInstalled: false, isSecure: true, hiddenAt: null, now: 100 * day, ...change });
    expect(banner()).toBe('install');
    for (const change of [{ isStandalone: true }, { isInstalled: true }, { isSecure: false }, { device: detect(MAC, 0) }, { hiddenAt: 71 * day }, { device: detect(ANDROID.replace('; K)', '; K; wv)')) }]) {
      expect(banner(change), JSON.stringify(change)).toBeNull();
    }
    expect(banner({ hiddenAt: 70 * day })).toBe('install');
    expect(banner({ hiddenAt: 101 * day })).toBe('install');
    const embedded = detect(SAFARI('18.5').replace(/ Version.*/, ''));
    expect(banner({ device: embedded })).toBe('open-safari');
    expect(banner({ device: embedded, isStandalone: true })).toBeNull();
  });
});

describe('« Partager » vers Elzevir', () => {
  it('nomme un livre d’après son type, et oublie un partage au bout d’une heure', async () => {
    const { sharedName, isExpired } = await load('src/install/shared.ts');
    expect(sharedName('Les Marées', 'application/epub+zip')).toBe('Les Marées.epub');
    expect(sharedName('Carnet.v2', 'application/x-cbz; a=b')).toBe('Carnet.v2.cbz');
    expect(sharedName('Les Marées.EPUB', 'application/epub+zip')).toBe('Les Marées.EPUB');
    expect(sharedName('liste.pdf', 'application/pdf')).toBe('liste.pdf');
    const now = 1_800_000_000_000;
    const uuid = '00000000-0000-4000-8000-000000000000';
    expect([`${now - 3_599_000}-${uuid}`, `${now - 3_601_000}-${uuid}`, '../x', ''].map((id) => isExpired(id, now))).toEqual([false, true, true, true]);
  });

  it('le manifeste, le Service Worker et la page parlent de la même adresse et du même champ', async () => {
    const { share_target: target, id, start_url: start } = JSON.parse(readFileSync(web('public/manifest.webmanifest'), 'utf8'));
    const worker = readFileSync(web('src/offline/worker.js'), 'utf8');
    const { SHARE_PATH, parseRoute } = await load('src/routes.ts');
    expect(target).toMatchObject({ action: SHARE_PATH, method: 'POST', enctype: 'multipart/form-data' });
    expect(worker).toContain(`const SHARE = '${SHARE_PATH}';`);
    expect(worker).toContain(`getAll('${target.params.files[0].name}')`);
    expect(parseRoute(SHARE_PATH, '?id=a&problem=autre')).toEqual({ kind: 'share', shareId: 'a', problem: null });
    // Les changer ferait une autre application aux yeux d'Android.
    expect([id, start]).toEqual(['/', '/']);
  });

  it('les manifestes ne diffèrent que par leurs couleurs, et la page choisit selon le thème, sur Android seulement', async () => {
    const manifest = (name: string) => JSON.parse(readFileSync(web(`public/${name}.webmanifest`), 'utf8'));
    const { theme_color: light, background_color: background, ...rest } = manifest('manifest');
    expect([light, background]).toEqual(['#F4F5F8', '#F4F5F8']);
    expect(manifest('manifest-dark')).toEqual({ ...rest, theme_color: '#0E1117', background_color: '#0E1117' });
    // Sans `theme_color`, la barre de navigation d'Android suit le téléphone.
    expect(manifest('manifest-system')).toEqual({ ...rest, background_color: background });

    const tag = /<link rel="manifest"[^>]*>/.exec(readFileSync(web('index.html'), 'utf8'))![0];
    const script = readFileSync(web('public/theme-init.js'), 'utf8');
    const { setThemeChoice } = await load('src/theme.ts');
    /** Adresse posée au chargement par theme-init.js, puis par l'application quand on choisit ce thème. */
    const hrefs = (userAgent: string, choice: string | null) => {
      const pick = (apply: (scope: Record<string, any>) => void) => { // eslint-disable-line @typescript-eslint/no-explicit-any
        const attributes = Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, value]));
        const dataset = Object.fromEntries(Object.entries(attributes).flatMap(([name, value]) => (name.startsWith('data-') ? [[name.slice(5), value]] : [])));
        const link = { dataset, getAttribute: (name: string) => attributes[name] ?? null, setAttribute: (name: string, value: string) => void (attributes[name] = value) };
        const window = { localStorage: { getItem: () => choice, setItem: () => undefined }, matchMedia: () => ({ matches: true }) };
        const document = { documentElement: { dataset: {}, setAttribute: () => undefined }, querySelector: (selector: string) => (selector.startsWith('link') ? link : null) };
        apply({ window, document, navigator: { userAgent } });
        return attributes.href;
      };
      const atLoad = pick((scope) => runInNewContext(script, scope));
      const inApp = pick((scope) => {
        Object.entries(scope).forEach(([name, value]) => vi.stubGlobal(name, value));
        try {
          setThemeChoice(choice ?? 'system');
        } finally {
          vi.unstubAllGlobals();
        }
      });
      return [atLoad, inApp];
    };
    const both = (href: string) => [href, href];
    expect(hrefs(ANDROID, 'dark')).toEqual(both('/manifest-dark.webmanifest'));
    expect(hrefs(ANDROID, 'light')).toEqual(both('/manifest.webmanifest'));
    expect(hrefs(ANDROID, null)).toEqual(both('/manifest-system.webmanifest'));
    expect(hrefs(SAFARI('26.1'), 'dark')).toEqual(both('/manifest.webmanifest'));
  });

  it('un formulaire envoyé au serveur, d’où qu’il vienne, n’ajoute rien', async () => {
    const context = await createTestContext();
    const member = new ApiClient(context.baseUrl);
    await member.login(MEMBER_USER, MEMBER_PASSWORD);
    const count = () => context.db.prepare('SELECT count(*) AS n FROM books').get();
    const before = count();
    const send = async (path: string, headers: Record<string, string>) => {
      const form = new FormData();
      form.append('books', new File([new Uint8Array(await buildEpub())], 'piege.epub', { type: 'application/epub+zip' }));
      return fetch(context.baseUrl + path, { method: 'POST', body: form, redirect: 'manual', headers });
    };
    for (const headers of [{}, { cookie: member.cookie, origin: 'https://ailleurs.example', 'sec-fetch-site': 'cross-site' }] as Record<string, string>[]) {
      const response = await send('/share', headers);
      expect([response.status, response.headers.get('location')]).toEqual([303, '/share?problem=lost']);
    }
    // L'envoi réel, lui, est refusé à un autre site, avec ou sans le cookie de session.
    expect((await send('/api/books', { origin: 'https://ailleurs.example' })).status).toBe(403);
    expect((await send('/api/books', { cookie: member.cookie, origin: 'https://ailleurs.example' })).status).toBe(403);
    expect(count()).toEqual(before);
    await context.close();
  });
});
