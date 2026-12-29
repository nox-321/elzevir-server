import { useEffect, useState } from 'react';
import { api } from './api';

/** Étiquettes de la bibliothèque, pour les proposer. Un échec est sans conséquence : on les tape. */
export function useKnownTags(): readonly string[] {
  const [tags, setTags] = useState<readonly string[]>([]);
  useEffect(() => {
    let active = true;
    api.listTags().then(
      (found) => active && setTags(found.map(({ tag }) => tag)),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, []);
  return tags;
}
