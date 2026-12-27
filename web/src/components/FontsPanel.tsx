import { useCallback, useEffect, useId, useRef, useState, type DragEvent } from 'react';
import { ApiError, api, formatError, type DeviceFont } from '../api';
import { focusById } from '../focus';
import { formatFileSize } from '../format';
import { useLanguage, useTranslate } from '../i18n/useTranslate';
import { ConfirmActions } from './ConfirmActions';

/** Limites du serveur. */
const MAX_FILE_MEGABYTES = 10;
const MAX_FONTS = 40;
const MAX_TOTAL_MEGABYTES = 100;

interface UploadReport {
  added: number;
  present: number;
  refused: Array<{ fileName: string; reason: string }>;
}

/** Polices que le module installe sur les liseuses du compte. */
export function FontsPanel({ onUnauthorized }: { onUnauthorized: () => void }) {
  const t = useTranslate();
  const language = useLanguage();
  const listId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [fonts, setFonts] = useState<DeviceFont[] | null>(null);
  const [report, setReport] = useState<UploadReport | null>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [asked, setAsked] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = useCallback(
    async (task: () => Promise<void>) => {
      setBusy(true);
      setError(null);
      try {
        await task();
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) onUnauthorized();
        else setError(formatError(err));
      } finally {
        setBusy(false);
      }
    },
    [onUnauthorized],
  );
  const load = useCallback(async () => setFonts(await api.listFonts()), []);

  // Relue si la langue change : une erreur du serveur est écrite dans la langue de la demande.
  useEffect(() => {
    setReport(null);
    void run(load);
  }, [run, load, language]);

  function addFiles(files: readonly File[]) {
    if (files.length === 0 || busy) return;
    setAsked(null);
    setReport(null);
    void run(async () => {
      const result: UploadReport = { added: 0, present: 0, refused: [] };
      try {
        for (const file of files) {
          setSending(file.name);
          if (file.size > MAX_FILE_MEGABYTES * 1024 * 1024) {
            result.refused.push({ fileName: file.name, reason: t('error.fileTooLarge', { max: MAX_FILE_MEGABYTES }) });
            continue;
          }
          try {
            if ((await api.uploadFont(file)).already_present) result.present += 1;
            else result.added += 1;
          } catch (err) {
            if (err instanceof ApiError && err.status === 401) throw err;
            result.refused.push({ fileName: file.name, reason: formatError(err) });
          }
        }
      } finally {
        setSending(null);
      }
      setReport(result);
      await load();
    });
  }

  function remove(id: number) {
    void run(async () => {
      try {
        await api.deleteFont(id);
      } catch (err) {
        // Déjà supprimée depuis un autre appareil : le résultat voulu est atteint.
        if (!(err instanceof ApiError && err.status === 404)) throw err;
      }
      setAsked(null);
      setReport(null);
      await load();
      focusById(listId);
    });
  }

  function handleDragLeave(event: DragEvent<HTMLElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
  }

  return (
    <>
      <p className="muted">{t('fonts.intro')}</p>

      <section
        className={`dropzone${dragging ? ' dropzone--active' : ''}`}
        aria-label={t('fonts.dropzone')}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={handleDragLeave}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          addFiles(Array.from(event.dataTransfer.files));
        }}
      >
        <p>{t('fonts.accepted', { file: MAX_FILE_MEGABYTES, count: MAX_FONTS, total: MAX_TOTAL_MEGABYTES })}</p>
        <p className="dropzone-hint">{t('uploads.dropHint')}</p>
        <input
          ref={inputRef}
          type="file"
          accept=".ttf,.otf,font/ttf,font/otf"
          multiple
          hidden
          onChange={(event) => {
            // Copie avant la remise à zéro, qui vide la `FileList`.
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            addFiles(files);
          }}
        />
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => inputRef.current?.click()}>
          {t('uploads.choose')}
        </button>
      </section>
      <p className="muted">{t('fonts.licence')}</p>

      <div role="status">
        {sending !== null && <p className="muted module-file">{t('fonts.sending', { name: sending })}</p>}
        {report && report.added > 0 && <p>{t('fonts.added', { count: report.added })}</p>}
        {report && report.present > 0 && <p className="muted">{t('fonts.present', { count: report.present })}</p>}
      </div>
      {report && report.refused.length > 0 && (
        <ul className="font-refusals" role="alert">
          {report.refused.map(({ fileName, reason }, index) => (
            <li key={index} className="form-error">
              {t('fonts.refused', { name: fileName, reason })}
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <div id={listId} tabIndex={-1}>
        {fonts?.length === 0 && <p className="muted">{t('fonts.none')}</p>}
        {fonts && fonts.length > 0 && (
          <ul className="token-list" aria-label={t('fonts.list')}>
            {fonts.map((font) => {
              const name = `${font.family} ${font.style}`;
              return (
                <li key={font.id}>
                  <span className="settings-row-text">
                    <bdi className="settings-row-title">{font.family}</bdi>
                    <span className="settings-row-hint">{t('fonts.detail', { style: font.style, size: formatFileSize(font.size) })}</span>
                  </span>
                  {asked === font.id ? (
                    <ConfirmActions
                      question={t('fonts.deleteQuestion', { name })}
                      detail={t('fonts.deleteDetail')}
                      confirmLabel={t('fonts.delete')}
                      busyLabel={t('common.deleting')}
                      busy={busy}
                      onCancel={() => {
                        setAsked(null);
                        focusById(`${listId}-${font.id}`);
                      }}
                      onConfirm={() => remove(font.id)}
                    />
                  ) : (
                    <button
                      type="button"
                      id={`${listId}-${font.id}`}
                      className="btn btn-danger"
                      aria-label={t('fonts.deleteNamed', { name })}
                      onClick={() => setAsked(font.id)}
                    >
                      {t('fonts.delete')}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}
