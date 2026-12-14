export const SERIES_PROFILE_KINDS = ['character', 'supporting', 'setting'] as const;
export type SeriesProfileKind = (typeof SERIES_PROFILE_KINDS)[number];

export interface SeriesProfile {
  id: string;
  kind: SeriesProfileKind;
  name: string;
  description: string;
  assetIds: string[];
}

export interface SeriesAsset {
  id: string;
  name: string;
  fileName: string;
}

export interface SeriesSelection {
  profiles: SeriesProfile[];
  assetIds: string[];
}

export interface SeriesInput extends SeriesSelection {
  name: string;
  premise: string;
}

export interface Series extends SeriesInput {
  id: string;
  archivedAt?: string | null;
}

export interface NewSeriesEpisode extends SeriesSelection {
  seriesId: string;
  direction: string;
  continuesFrom: number | null;
  lengthSec: number;
}

export interface SeriesEpisode {
  seriesId: string;
  number: number;
  projectId: string | null;
  title: string;
  continuesFrom: number | null;
  lengthSec: number;
  approvedRecap: string | null;
}

export interface SeriesDetail {
  series: Series;
  assets: SeriesAsset[];
  assetFolder: string;
  episodes: SeriesEpisode[];
}

export const SERIES_CONTEXT_FILE = 'tayang-series-context.json';
export const SERIES_RECAP_START = '<tayang-episode-recap>';
export const SERIES_RECAP_END = '</tayang-episode-recap>';
