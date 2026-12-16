import { Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { SERIES_PROFILE_KINDS, type SeriesAsset, type SeriesProfile, type SeriesSelection } from '@tayang/shared';
import { Button } from '@/components/Button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

function AssetChecks({ assets, selected, onChange }: {
  assets: SeriesAsset[];
  selected: string[];
  onChange(ids: string[]): void;
}) {
  return (
    <ul className="grid list-none gap-1 p-0 sm:grid-cols-2">
      {assets.map((asset) => (
        <li key={asset.id} className="min-w-0">
          <label className="flex items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-raised" title={asset.name}>
            <input type="checkbox" className="mt-0.5 accent-primary" checked={selected.includes(asset.id)}
              onChange={(e) => onChange(e.target.checked ? [...selected, asset.id] : selected.filter((id) => id !== asset.id))} />
            <span className="truncate">{asset.name}</span>
          </label>
        </li>
      ))}
    </ul>
  );
}

export function SelectionEditor({ value, assets, onChange }: {
  value: SeriesSelection;
  assets: SeriesAsset[];
  onChange(selection: SeriesSelection): void;
}) {
  const { t } = useTranslation();
  const setProfiles = (profiles: SeriesProfile[]) => onChange({ ...value, profiles });
  const updateProfile = (id: string, patch: Partial<SeriesProfile>) =>
    setProfiles(value.profiles.map((p) => p.id === id ? { ...p, ...patch } : p));

  return (
    <div className="grid gap-4">
      {SERIES_PROFILE_KINDS.map((kind) => (
        <section key={kind} className="grid gap-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-medium">{t(`series.profiles.${kind}`)}</h3>
            <Button type="button" variant="ghost" className="h-8 px-2" onClick={() => setProfiles([
              ...value.profiles, { id: crypto.randomUUID(), kind, name: '', description: '', assetIds: [] },
            ])}>
              <Plus size={14} aria-hidden="true" />{t(`series.addProfile.${kind}`)}
            </Button>
          </div>
          {value.profiles.filter((p) => p.kind === kind).map((profile) => (
            <div key={profile.id} className="grid gap-2 rounded-lg border border-border bg-card p-3">
              <div className="flex items-end gap-2">
                <label className="grid flex-1 gap-1 text-sm">
                  {t('series.profileName')}
                  <Input value={profile.name} required onChange={(e) => updateProfile(profile.id, { name: e.target.value })} />
                </label>
                <Button type="button" variant="ghost" className="w-9 shrink-0 px-0"
                  aria-label={t('series.removeProfile', { name: profile.name })}
                  onClick={() => setProfiles(value.profiles.filter((p) => p.id !== profile.id))}>
                  <X size={16} aria-hidden="true" />
                </Button>
              </div>
              <label className="grid gap-1 text-sm">
                {t('series.profileDescription')}
                <Textarea value={profile.description} onChange={(e) => updateProfile(profile.id, { description: e.target.value })} />
              </label>
              {assets.length > 0 && (
                <fieldset>
                  <legend className="text-sm text-text-2">{t('series.profileAssets')}</legend>
                  <AssetChecks assets={assets} selected={profile.assetIds} onChange={(assetIds) => updateProfile(profile.id, { assetIds })} />
                </fieldset>
              )}
            </div>
          ))}
        </section>
      ))}
      {assets.length > 0 && (
        <fieldset className="rounded-lg border border-border p-3">
          <legend className="px-1 font-medium">{t('series.sharedAssets')}</legend>
          <AssetChecks assets={assets} selected={value.assetIds} onChange={(assetIds) => onChange({ ...value, assetIds })} />
        </fieldset>
      )}
    </div>
  );
}
