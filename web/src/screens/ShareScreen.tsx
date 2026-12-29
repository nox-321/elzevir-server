import { useEffect, useRef, useState } from 'react';
import { BackIcon } from '../components/Icons';
import type { Notify } from '../components/Notice';
import { UploadList } from '../components/UploadList';
import { formatFileSize } from '../format';
import { useTranslate } from '../i18n/useTranslate';
import { readEpubAuthor } from '../install/epubAuthor';
import { forgetShare, forgetSharedFile, readShare, type SharedFile } from '../install/shared';
import { isEpubName, refusalReason, uploadSummary } from '../uploads';
import { useUploads } from '../useUploads';

interface ShareScreenProps {
  shareId: string | null;
  /** Le partage n'a pas pu être reçu. */
  problem: 'lost' | 'full' | null;
  onOpenBook: (bookId: number) => void;
  /** Quitte l'écran ; `message` s'affiche sur le suivant. */
  onClose: (message?: string) => void;
  notify: Notify;
  onUnauthorized: () => void;
}

/**
 * Fichiers partagés par une autre application (Android). Rien ne part avant « Ajouter » : n'importe quelle page web peut ouvrir cet écran,
 * avec les fichiers de son choix. Ils sont lus une fois pour toutes : ce qui est affiché est ce qui sera envoyé.
 */
export function ShareScreen({ shareId, problem, onOpenBook, onClose, notify, onUnauthorized }: ShareScreenProps) {
  const t = useTranslate();
  const [files, setFiles] = useState<SharedFile[] | null>(shareId === null ? [] : null);
  const [authors, setAuthors] = useState<ReadonlyMap<string, string>>(new Map());
  const sentRef = useRef<SharedFile[]>([]);
  const uploads = useUploads({
    onUnauthorized,
    onFinished: (items) => {
      const summary = uploadSummary(items);
      if (items.every(({ state }) => state.kind === 'done' && state.duplicate === null)) {
        if (shareId !== null) void forgetShare(shareId);
        onClose(summary);
      } else notify('info', summary);
    },
  });

  useEffect(() => {
    if (shareId === null) return;
    let active = true;
    void (async () => {
      const found = await readShare(shareId).catch(() => []);
      if (!active) return;
      setFiles(found);
      for (const { key, file } of found) {
        if (!isEpubName(file.name) || refusalReason(file.name, file.size) !== null) continue;
        const author = await readEpubAuthor(file);
        if (!active) return;
        if (author !== null) setAuthors((known) => new Map(known).set(key, author));
      }
    })();
    return () => {
      active = false;
    };
  }, [shareId]);

  // Au fur et à mesure : si la session expire en route, on ne repropose que ce qui n'est pas parti.
  useEffect(() => {
    uploads.items.forEach(({ state }, index) => {
      const sent = sentRef.current[index];
      if (sent && (state.kind === 'done' || (state.kind === 'error' && state.bookId !== null))) void forgetSharedFile(sent.key);
    });
  }, [uploads.items]);

  function cancel() {
    if (shareId !== null) void forgetShare(shareId);
    onClose();
  }

  const refusals = (files ?? []).map(({ file, size }) => refusalReason(file.name, size));
  const accepted = (files ?? []).filter((_, index) => refusals[index] === null);
  const isSending = uploads.items.length > 0;

  function add() {
    if (sentRef.current.length > 0) return;
    sentRef.current = accepted;
    uploads.addFiles(accepted.map(({ file }) => file));
  }

  return (
    <div className="share-screen">
      <header className="edit-head">
        <button type="button" className="btn-plain" aria-label={t('common.back')} disabled={uploads.running} onClick={cancel}>
          <BackIcon size={24} />
        </button>
        <h1>{t('shared.title')}</h1>
      </header>

      {isSending ? (
        <>
          <UploadList items={uploads.items} onOpenBook={onOpenBook} />
          {!uploads.running && (
            <button type="button" className="btn install-wide" onClick={cancel}>
              {t('common.close')}
            </button>
          )}
        </>
      ) : files === null ? (
        <p className="muted" role="status">{t('shared.loading')}</p>
      ) : files.length === 0 ? (
        <>
          <p className="card install-card" role="alert">{t(problem === 'full' ? 'offline.full' : problem === 'lost' ? 'shared.lost' : 'shared.gone')}</p>
          <button type="button" className="btn install-wide" onClick={cancel}>
            {t('common.close')}
          </button>
        </>
      ) : (
        <>
          <ul className="share-list">
            {files.map(({ key, file, size }, index) => {
              const author = authors.get(key);
              return (
                <li key={key} className="card install-card">
                  <h2>{file.name}</h2>
                  <p>{refusals[index] === null ? `${formatFileSize(size)} · ${isEpubName(file.name) ? 'EPUB' : 'CBZ'}` : formatFileSize(size)}</p>
                  {author && <p className="muted share-author">{t('shared.author', { author })}</p>}
                  {refusals[index] && <p className="share-refusal">{refusals[index]}</p>}
                </li>
              );
            })}
          </ul>
          <div className="share-actions">
            {accepted.length > 0 && (
              <button type="button" className="btn btn-primary install-wide" onClick={add}>
                {t('shared.add', { count: accepted.length })}
              </button>
            )}
            <button type="button" className="btn-text install-wide" onClick={cancel}>
              {t('common.cancel')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
