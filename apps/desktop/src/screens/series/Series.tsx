import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Archive, ArchiveRestore, ChevronLeft, ChevronRight, Clapperboard, Plus, Trash2 } from 'lucide-react';
import type { Series as SeriesRecord, SeriesDetail, SeriesEpisode, SeriesSelection, VideoKind } from '@tayang/shared';
import { Button } from '@/components/Button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useStyles } from '@/components/TemplateChip';
import { approveEpisodeRecap, deleteSeriesEpisode, getSeriesDetail, listProjects, listSeries, saveSeries, setSeriesArchived } from '@/lib/ipc';
import { askForRecap, episodeChat, loadRecapDraft, syncEpisodeRecaps } from '@/lib/series';
import { startTopic } from '@/lib/topics';
import { useApp } from '@/state/app';
import { useChat } from '@/state/chat';
import { SelectionEditor } from './SeriesSelection';

const SELECT = 'h-9 min-w-0 rounded-md border border-input bg-card px-2 text-sm focus-visible:border-ring';
const VIDEO_KINDS: VideoKind[] = ['explainer', 'promo', 'quote', 'news', 'tutorial', 'data', 'event'];

function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function run(action: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}

function ErrorMessage({ message }: { message: string }) {
  return message ? <p role="alert" className="text-sm text-destructive">{message}</p> : null;
}

function FormDialog({ children, title, description, busy, close }: {
  children: ReactNode;
  title: string;
  description: string;
  busy: boolean;
  close(): void;
}) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) close(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function Series({ id }: { id?: string }) {
  return (
    <div className="h-full overflow-y-auto p-8">
      <div className="mx-auto flex max-w-5xl flex-col gap-6">
        {id ? <SeriesPage id={id} /> : <SeriesList />}
      </div>
    </div>
  );
}

function SeriesList() {
  const { t } = useTranslation();
  const navigate = useApp((s) => s.navigate);
  const [series, setSeries] = useState<SeriesRecord[] | null>(null);
  const [creating, setCreating] = useState(false);
  const load = useAction();
  const refresh = () => load.run(async () => setSeries(await listSeries()));
  useEffect(() => { void refresh(); }, []);
  const archive = (row: SeriesRecord) => {
    void load.run(async () => {
      await setSeriesArchived(row.id, true);
      setSeries(await listSeries());
    });
  };
  const active = series?.filter((row) => !row.archivedAt) ?? [];

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[28px] font-semibold tracking-tight">{t('series.title')}</h1>
        <Button onClick={() => setCreating(true)}><Plus size={16} aria-hidden="true" />{t('series.newSeries')}</Button>
      </header>
      <ErrorMessage message={load.error} />
      {load.error && <Button variant="secondary" className="w-fit" onClick={() => void refresh()}>{t('common.tryAgain')}</Button>}
      {load.busy && !series && <p role="status" className="text-sm text-text-2">{t('series.loading')}</p>}
      {series && active.length === 0 && (
        <div className="grid justify-items-center gap-3 rounded-xl border border-dashed border-border px-6 py-14 text-center">
          <Clapperboard className="text-primary" size={28} aria-hidden="true" />
          <p className="max-w-md text-sm text-text-2">{t('series.empty')}</p>
        </div>
      )}
      {active.length > 0 && (
        <ul className="grid list-none gap-3 p-0 sm:grid-cols-2">
          {active.map((row) => (
            <li key={row.id} className="group flex items-center rounded-xl border border-border bg-card hover:bg-raised">
              <button className="flex min-w-0 flex-1 items-center gap-4 p-4 text-left"
                onClick={() => navigate({ name: 'series', id: row.id })}>
                <Clapperboard size={19} className="shrink-0 text-primary" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{row.name}</span>
                  {row.premise && <span className="line-clamp-2 text-sm text-text-2">{row.premise}</span>}
                </span>
                <ChevronRight size={16} aria-hidden="true" className="shrink-0 text-text-3" />
              </button>
              <Button variant="ghost" size="sm" className="mr-2 shrink-0 text-text-3 opacity-0 transition-opacity hover:text-text group-hover:opacity-100 focus-visible:opacity-100"
                title={t('series.archive')} aria-label={`${t('series.archive')} ${row.name}`}
                onClick={() => archive(row)}>
                <Archive size={15} aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      {creating && <SeriesForm close={() => setCreating(false)} saved={(row) => navigate({ name: 'series', id: row.id })} />}
    </>
  );
}

function SeriesPage({ id }: { id: string }) {
  const { t } = useTranslation();
  const navigate = useApp((s) => s.navigate);
  const [detail, setDetail] = useState<SeriesDetail | null>(null);
  const [dialog, setDialog] = useState<'edit' | 'episode' | SeriesEpisode | null>(null);
  const [deletingEpisode, setDeletingEpisode] = useState<SeriesEpisode | null>(null);
  const action = useAction();
  const reload = async () => setDetail(await syncEpisodeRecaps(await getSeriesDetail(id)));
  useEffect(() => { void action.run(reload); }, [id]);

  async function openEpisode({ projectId, title, lengthSec }: SeriesEpisode) {
    if (!projectId) return;
    const chat = await episodeChat(projectId);
    await useChat.getState().load(chat.id);
    const state = useChat.getState();
    const hasReply = state.messages[chat.id]?.some((message) =>
      message.role === 'agent' && message.parts.some((part) => part.type === 'text' && part.text.trim()),
    );
    const draft = !hasReply && !state.streaming[chat.id] ? t('chat.writeScript', { title, seconds: lengthSec }) : undefined;
    navigate({ name: 'chat', chatId: chat.id, seriesId: id, draft });
  }

  const close = () => setDialog(null);
  return (
    <>
      <Button variant="ghost" className="w-fit px-0" onClick={() => navigate({ name: 'series' })}>
        <ChevronLeft size={16} aria-hidden="true" />{t('series.title')}
      </Button>
      <ErrorMessage message={action.error} />
      {!detail && action.busy && <p role="status" className="text-sm text-text-2">{t('series.loading')}</p>}
      {!detail && action.error && <Button variant="secondary" className="w-fit" onClick={() => void action.run(reload)}>{t('common.tryAgain')}</Button>}
      {detail && (
        <>
          <header className="flex flex-wrap items-start gap-2">
            <div className="min-w-0 flex-1">
              <h1 className="break-words text-[28px] font-semibold tracking-tight">{detail.series.name}</h1>
              {detail.series.premise && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-text-2">{detail.series.premise}</p>}
            </div>
            <Button variant="ghost" disabled={action.busy} onClick={() => void action.run(async () => {
              const next = !detail.series.archivedAt;
              await setSeriesArchived(detail.series.id, next);
              if (next) navigate({ name: 'series' });
              else setDetail({ ...detail, series: { ...detail.series, archivedAt: null } });
            })}>
              {detail.series.archivedAt ? <ArchiveRestore size={15} aria-hidden="true" /> : <Archive size={15} aria-hidden="true" />}
              {detail.series.archivedAt ? t('series.restore') : t('series.archive')}
            </Button>
            <Button variant="secondary" disabled={action.busy} onClick={() => setDialog('edit')}>{t('series.edit')}</Button>
            <Button disabled={action.busy} onClick={() => setDialog('episode')}><Plus size={16} aria-hidden="true" />{t('series.makeEpisode')}</Button>
          </header>

          <section className="grid gap-3">
            <h2 className="text-lg font-semibold">{t('series.episodes')}</h2>
            {detail.episodes.length === 0 ? <p className="rounded-xl border border-dashed border-border p-5 text-sm text-text-2">{t('series.noEpisodes')}</p> : (
              <ol className="list-none divide-y divide-border rounded-xl border border-border p-0">
                {detail.episodes.map((episode) => (
                  <li key={episode.number} className="flex flex-wrap items-center gap-3 p-4">
                    <div className="min-w-0 flex-1">
                      <h3 className="break-words font-medium">{t('series.episodeLabel', { number: episode.number, title: episode.title })}</h3>
                      <div className="flex flex-wrap gap-x-3 text-sm text-text-2">
                        <span>{episode.continuesFrom === null ? t('series.standalone') : t('series.continues', { number: episode.continuesFrom })}</span>
                        {episode.approvedRecap && <span>{t('series.recapApproved')}</span>}
                        {episode.projectId === null && <span>{t('series.videoDeleted')}</span>}
                      </div>
                    </div>
                    <Button variant="ghost" disabled={action.busy} onClick={() => setDialog(episode)}>{t('series.recap')}</Button>
                    {episode.projectId && (
                      <Button variant="secondary" disabled={action.busy}
                        onClick={() => void action.run(() => openEpisode(episode))}>
                        {t('series.openVideo')}
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" disabled={action.busy}
                      className="text-text-3 hover:text-orange-light"
                      title={t('series.deleteEpisode')} aria-label={`${t('series.deleteEpisode')} ${episode.number}`}
                      onClick={() => setDeletingEpisode(episode)}>
                      <Trash2 size={15} aria-hidden="true" />
                    </Button>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </>
      )}
      {dialog === 'edit' && detail && (
        <SeriesForm detail={detail} close={close} saved={(series) => {
          setDetail({ ...detail, series });
          close();
        }} />
      )}
      {dialog === 'episode' && detail && <EpisodeForm detail={detail} close={close} />}
      {dialog && typeof dialog === 'object' && detail && (
        <RecapForm episode={dialog} close={close} saved={(recap) => {
          setDetail({ ...detail, episodes: detail.episodes.map((ep) => ep.number === dialog.number ? { ...ep, approvedRecap: recap } : ep) });
          close();
        }} />
      )}
      {deletingEpisode && detail && (
        <FormDialog
          close={() => setDeletingEpisode(null)}
          busy={action.busy}
          title={t('series.deleteEpisodeTitle', { number: deletingEpisode.number })}
          description={t('series.deleteEpisodeBody', { title: deletingEpisode.title })}
        >
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={action.busy} onClick={() => setDeletingEpisode(null)}>
              {t('common.cancel')}
            </Button>
            <Button type="button" disabled={action.busy} onClick={() => void action.run(async () => {
              await deleteSeriesEpisode(detail.series.id, deletingEpisode.number);
              setDeletingEpisode(null);
              await reload();
            })}>
              {t('series.deleteEpisode')}
            </Button>
          </DialogFooter>
        </FormDialog>
      )}
    </>
  );
}

function SeriesForm({ detail, close, saved }: { detail?: SeriesDetail; close(): void; saved(series: SeriesRecord): void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(detail?.series.name ?? '');
  const [premise, setPremise] = useState(detail?.series.premise ?? '');
  const [selection, setSelection] = useState<SeriesSelection>({
    profiles: detail?.series.profiles ?? [], assetIds: detail?.series.assetIds ?? [],
  });
  const action = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => saved(await saveSeries(detail?.series.id ?? null, { name, premise, ...selection })));
  };
  return (
    <FormDialog close={close} busy={action.busy} title={t(detail ? 'series.edit' : 'series.newSeries')} description={t('series.seriesFormHint')}>
      <form onSubmit={submit}>
        <fieldset disabled={action.busy} className="grid gap-4">
          <label className="grid gap-1 text-sm">{t('series.name')}<Input value={name} required onChange={(e) => setName(e.target.value)} /></label>
          <label className="grid gap-1 text-sm">{t('series.premise')}<Textarea value={premise} onChange={(e) => setPremise(e.target.value)} /></label>
          <SelectionEditor value={selection} onChange={setSelection} assets={detail?.assets ?? []} />
          <ErrorMessage message={action.error} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>{t('common.cancel')}</Button>
            <Button type="submit" disabled={!name.trim()}>{t('series.save')}</Button>
          </DialogFooter>
        </fieldset>
      </form>
    </FormDialog>
  );
}

function EpisodeForm({ detail, close }: { detail: SeriesDetail; close(): void }) {
  const { t } = useTranslation();
  const { series, assets } = detail;
  const settings = useApp((s) => s.settings);
  const styles = useStyles();
  const sources = detail.episodes.filter((episode) => episode.approvedRecap !== null).reverse();
  const [title, setTitle] = useState('');
  const [direction, setDirection] = useState('');
  const [kind, setKind] = useState<VideoKind>('explainer');
  const [styleId, setStyleId] = useState('');
  const [length, setLength] = useState('45');
  useEffect(() => {
    const projectIds = detail.episodes.map((ep) => ep.projectId).filter((pid): pid is string => !!pid);
    if (projectIds.length === 0) return;
    let alive = true;
    try {
      listProjects()
        .then((all) => {
          if (!alive) return;
          const byId = new Map(all.map((p) => [p.id, p]));
          // Prefer the most recent episode's styleId, falling back to earlier episodes.
          for (const pid of [...projectIds].reverse()) {
            const sid = byId.get(pid)?.styleId;
            if (sid) {
              setStyleId((cur) => cur || sid);
              break;
            }
          }
        })
        .catch(() => {});
    } catch {
      // Unmocked listProjects in isolated tests.
    }
    return () => { alive = false; };
  }, [detail.episodes]);
  const [continues, setContinues] = useState(false);
  const [source, setSource] = useState(sources[0]?.number);
  const [selection, setSelection] = useState<SeriesSelection>({ profiles: series.profiles, assetIds: series.assetIds });
  const action = useAction();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const continuesFrom = continues ? source : null;
    if (!settings || continuesFrom === undefined) return;
    const lengthSec = Number(length);
    void action.run(() => startTopic({ title: title.trim(), kind, lengthSec }, {
      settings,
      agent: settings.defaultAgent,
      styleId: styleId || null,
      episode: { seriesId: series.id, direction, lengthSec, continuesFrom, ...selection },
    }));
  };
  return (
    <FormDialog close={close} busy={action.busy} title={t('series.makeEpisode')} description={t('series.episodeFormHint')}>
      <form onSubmit={submit} onInvalid={(e) => {
        const section = (e.target as HTMLElement).closest('details');
        if (section) section.open = true;
      }}>
        <fieldset disabled={action.busy} className="grid gap-4">
          <label className="grid gap-1 text-sm">{t('series.episodeTitle')}<Input value={title} required onChange={(e) => setTitle(e.target.value)} /></label>
          <fieldset className="grid gap-2">
            <legend className="mb-1 font-medium">{t('series.storyMode')}</legend>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="story-mode" className="accent-primary" checked={!continues} onChange={() => setContinues(false)} />{t('series.standalone')}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="story-mode" className="accent-primary" checked={continues} disabled={sources.length === 0}
                onChange={() => setContinues(true)} />{t('series.continuation')}
            </label>
            {sources.length === 0 && <p className="text-xs text-text-2">{t('series.noApprovedRecap')}</p>}
            {continues && (
              <label className="grid gap-1 text-sm">
                {t('series.storySource')}
                <select className={SELECT} value={source} onChange={(e) => setSource(Number(e.target.value))}>
                  {sources.map((ep) => <option key={ep.number} value={ep.number}>{t('series.episodeLabel', { number: ep.number, title: ep.title })}</option>)}
                </select>
              </label>
            )}
          </fieldset>
          <label className="grid gap-1 text-sm">{t('series.direction')}<Textarea value={direction} required onChange={(e) => setDirection(e.target.value)} /></label>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="grid gap-1 text-sm">
              {t('series.length')}
              <Input type="number" required min={1} step={1} value={length} onChange={(e) => setLength(e.target.value)} />
            </label>
            <label className="grid gap-1 text-sm">
              {t('series.videoKind')}
              <select className={SELECT} value={kind} onChange={(e) => setKind(e.target.value as VideoKind)}>
                {VIDEO_KINDS.map((value) => <option key={value} value={value}>{t(`kinds.${value}`)}</option>)}
              </select>
            </label>
            <label className="grid gap-1 text-sm">
              {t('series.style')}
              <select className={SELECT} value={styleId} onChange={(e) => setStyleId(e.target.value)}>
                <option value="">{t('series.defaultStyle')}</option>
                {styles.map((style) => <option key={style.id} value={style.id}>{style.name}</option>)}
              </select>
            </label>
          </div>
          <details className="rounded-lg border border-border p-3">
            <summary className="cursor-pointer font-medium">{t('series.customizeEpisode')}</summary>
            <div className="pt-3"><SelectionEditor value={selection} assets={assets} onChange={setSelection} /></div>
          </details>
          <ErrorMessage message={action.error} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>{t('common.cancel')}</Button>
            <Button type="submit" disabled={!settings || !title.trim() || !direction.trim()}>
              {t(action.busy ? 'series.starting' : 'series.makeEpisode')}
            </Button>
          </DialogFooter>
        </fieldset>
      </form>
    </FormDialog>
  );
}

function RecapForm({ episode, close, saved }: { episode: SeriesEpisode; close(): void; saved(recap: string): void }) {
  const { t } = useTranslation();
  const [recap, setRecap] = useState(episode.approvedRecap ?? '');
  const [drafting, setDrafting] = useState(false);
  const [draftError, setDraftError] = useState('');
  const action = useAction();
  const projectId = episode.projectId;
  useEffect(() => {
    if (episode.approvedRecap || !projectId) return;
    let cancelled = false;
    setDrafting(true);
    setDraftError('');
    void (async () => {
      try {
        const { draft, busy } = await loadRecapDraft(projectId);
        if (cancelled) return;
        if (draft) {
          setRecap(draft);
          return;
        }
        if (busy) {
          setDraftError(t('series.chatBusy'));
          return;
        }
        const generated = await askForRecap(projectId);
        if (!cancelled) setRecap(generated);
      } catch (e) {
        if (!cancelled) setDraftError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setDrafting(false);
      }
    })();
    return () => { cancelled = true; };
  }, [episode.approvedRecap, episode.number, episode.seriesId, projectId, t]);
  const regenerate = () => {
    if (!projectId) return;
    setDraftError('');
    void action.run(async () => {
      const generated = await askForRecap(projectId);
      setRecap(generated);
    });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void action.run(async () => {
      await approveEpisodeRecap(episode.seriesId, episode.number, recap.trim());
      saved(recap.trim());
    });
  };
  return (
    <FormDialog close={close} busy={action.busy} title={t('series.recap')}
      description={t('series.episodeLabel', { number: episode.number, title: episode.title })}>
      <form onSubmit={submit}>
        <fieldset disabled={action.busy || drafting} className="grid gap-3">
          {projectId && (
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="secondary" onClick={regenerate}>{t('series.askRecap')}</Button>
              {drafting && <span className="text-xs text-muted-foreground">{t('series.draftingRecap')}</span>}
            </div>
          )}
          <label className="grid gap-1 text-sm">
            {t('series.recapText')}
            <Textarea className="min-h-32" value={recap} required onChange={(e) => setRecap(e.target.value)} />
          </label>
          <ErrorMessage message={action.error || draftError} />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={close}>{t('common.cancel')}</Button>
            <Button type="submit" disabled={!recap.trim()}>{t('series.approveRecap')}</Button>
          </DialogFooter>
        </fieldset>
      </form>
    </FormDialog>
  );
}

