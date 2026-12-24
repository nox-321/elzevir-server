# Translating Elzevir

Elzevir ships in French and English. Adding a language takes one translation file and one registry line for the web app, and the same for the server; nothing else in the code changes.

| Part | Translations | Registry |
|---|---|---|
| Web app and web reader | `web/src/i18n/locales/<code>.ts` | `web/src/i18n/languages.ts` |
| Server (error messages, OPDS catalog) | `server/src/i18n/locales/<code>.ts` | `server/src/i18n/languages.ts` |

The KOReader plugin is translated in its own repository: see [its guide](https://github.com/nox-321/elzevir-companion/blob/main/docs/TRANSLATING.md). Use the same language code there.

## Adding a language

The examples below add German (`de`). `<code>` is a [BCP 47 tag](https://www.rfc-editor.org/info/bcp47): `de`, `pt`, or `pt-BR` for a regional variant. Quote the key in the registry if it contains a hyphen. Use the same code everywhere.

1. **Web.** Copy `web/src/i18n/locales/en.ts` to `de.ts`, rename the constant to `de` and translate the values. Then register it in `web/src/i18n/languages.ts`, under its own name:

   ```ts
   import { de } from './locales/de';

   export const LANGUAGES = {
     fr: { name: 'Français', messages: fr },
     en: { name: 'English', messages: en },
     de: { name: 'Deutsch', messages: de },
   } satisfies Record<string, Language>;
   ```

2. **Server.** Do the same with `server/src/i18n/locales/en.ts` and `server/src/i18n/languages.ts`. Imports end in `.js` there. `validation` provides the messages of the [zod](https://zod.dev) library, which has its own translations:

   ```ts
   import { de } from './locales/de.js';

   de: { messages: de, validation: z.locales.de().localeError },
   ```

3. **Check.** From the repository root:

   ```bash
   npm run typecheck
   npm test
   npm run build
   ```

The language then appears in Settings, is detected from the browser, and is accepted by `DEFAULT_LANGUAGE`.

Right-to-left languages are not supported: the layout would need work first.

## Writing translations

French (`fr.ts`) is the reference: its keys and parameters apply to every language. English (`en.ts`) is often the easier source to translate from.

- **Keys** stay as they are; translate only the values. A missing, extra or misspelled key fails the checks.
- **Parameters** such as `{title}` must all be kept, under the same name. Move them wherever the sentence needs them.
- **Plurals** depend on `{count}`. Provide the [`Intl.PluralRules`](https://developer.mozilla.org/docs/Web/JavaScript/Reference/Global_Objects/Intl/PluralRules) categories your language uses (`zero`, `one`, `two`, `few`, `many`, `other`); `other` is required and covers any category you leave out:

  ```ts
  'format.bookCount': { one: '{count} książka', few: '{count} książki', many: '{count} książek', other: '{count} książki' },
  ```

- **Bold text** is marked `<b>…</b>`, only in the values that already contain it. No other tag is recognized.
- **Non-breaking spaces** are written `\u00a0`, so they can be seen in the file.
- **KOReader menu names** in the setup guide (`settings.guide.*`) must match what KOReader displays in your language.
- Keep **terms consistent** between the web and the server: shelf, trash, cover, volume, sync key, statuses.
- Keep it short: buttons and navigation labels must fit on a 320 px wide screen.

- **Dates and times** are formatted by the browser unless the account sets its own numeric format, except for `time.24h`, which writes the time of day in your language's 24-hour style. Dates in words always follow the language.

Decimal numbers and language names are formatted by the browser. Do not translate book data, shelf names, or the names Elzevir, KOReader, OPDS, EPUB and ISBN.

## Adding text to the code

Add the key to `fr.ts` **and** to every other language, then use it:

- in a React component: `const t = useTranslate();`, then `t('book.trashed', { title })`;
- elsewhere in the web app: `t()` from `web/src/i18n/language.ts`;
- for a value containing `<b>`: `<RichText text={t('settings.guide.menu')} />`;
- on the server: `msg('book.notFound')`, translated when the response is sent, or `throw new HttpError(404, 'book.notFound')`.

Write whole sentences with parameters. Never assemble a sentence from translated fragments, since word order differs between languages. If a key is missing at runtime, the English text is shown.

## How the language is chosen

| Where | Language |
|---|---|
| Web, signed out | browser language |
| Web, signed in | the account's Language setting; "Automatic" follows the browser |
| OPDS catalog | the account's setting; "Automatic" uses `DEFAULT_LANGUAGE` |
| Server errors | the account's setting, then the `Accept-Language` header, then `DEFAULT_LANGUAGE` |

The most specific match wins (`pt-BR`, then `pt`). If none of the preferred languages is available, English is used.

The KOReader plugin follows KOReader's language and sends it in `Accept-Language`, so server errors shown on the e-reader follow it unless the account has a language of its own.
