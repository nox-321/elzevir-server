import { useCallback, useSyncExternalStore } from 'react';
import { getLanguage, subscribeToLanguage } from './language';
import type { LanguageCode } from './languages';
import type { MessageKey } from './messages';
import { translate, type TranslateArgs } from './translate';

type Translate = <Key extends MessageKey>(key: Key, ...params: TranslateArgs<Key>) => string;

/** Langue affichée ; le composant se redessine quand elle change. */
export function useLanguage(): LanguageCode {
  return useSyncExternalStore(subscribeToLanguage, getLanguage);
}

/** Fonction de traduction dans la langue affichée ; elle ne change qu'avec la langue. */
export function useTranslate(): Translate {
  const language = useLanguage();
  return useCallback<Translate>((key, ...params) => translate(language, key, ...params), [language]);
}
