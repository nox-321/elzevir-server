import type { ServerModule } from '../api';
import { ModulePanelFrame } from '../components/ModulePanelFrame';
import { useTranslate } from '../i18n/useTranslate';
import { canOpenPanel } from '../modulePanel';

interface ModuleScreenProps {
  moduleId: string;
  isAdmin: boolean;
  /** `null` : pas encore lus. */
  modules: ServerModule[] | null;
  error: string | null;
  onReload: () => Promise<void>;
  onNavigate: (path: string) => void;
}

/** Panneau d'un module en pleine page, qu'il soit ou non dans le menu. */
export function ModuleScreen({ moduleId, isAdmin, modules, error, onReload, onNavigate }: ModuleScreenProps) {
  const t = useTranslate();
  const module = modules?.find(({ id }) => id === moduleId);

  if (module?.ui && canOpenPanel(module)) {
    const { title } = module.ui;
    return (
      <>
        <h1 className="sr-only">{title}</h1>
        {/* Une mise à jour du module remplace son panneau. */}
        <ModulePanelFrame key={`${module.version} ${module.installed_at}`} id={moduleId} title={title} fullPage onReload={onReload} />
      </>
    );
  }

  if (isAdmin && !modules) {
    return error ? (
      <div className="backup-message">
        <p className="form-error" role="alert">
          {error}
        </p>
        <button type="button" className="btn" onClick={() => void onReload()}>
          {t('common.retry')}
        </button>
      </div>
    ) : (
      <p className="muted">{t('modules.loading')}</p>
    );
  }

  return (
    <div className="stack">
      <h1>{t('modules.unavailable')}</h1>
      <p>{t(isAdmin ? 'modules.unavailableText' : 'modules.unavailableMember')}</p>
      {isAdmin && (
        <div>
          <button type="button" className="btn" onClick={() => onNavigate('/settings')}>
            {t('modules.openSettings')}
          </button>
        </div>
      )}
    </div>
  );
}
