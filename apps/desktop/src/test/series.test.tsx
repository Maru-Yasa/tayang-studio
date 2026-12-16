import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type SeriesDetail } from '@tayang/shared';
import { Series } from '@/screens/series/Series';
import { getSeriesDetail } from '@/lib/ipc';
import { startTopic } from '@/lib/topics';
import { useApp } from '@/state/app';

vi.mock('@tauri-apps/api/core', () => ({ convertFileSrc: (path: string) => path }));
vi.mock('@/lib/ipc', () => ({ getSeriesDetail: vi.fn() }));
vi.mock('@/components/TemplateChip', () => ({ useStyles: () => [] }));
vi.mock('@/lib/topics', () => ({ startTopic: vi.fn(async () => {}) }));
vi.mock('@/state/chat', () => ({ useChat: { getState: vi.fn() } }));

const detail: SeriesDetail = {
  series: {
    id: 'series', name: 'Stasiun Bintang', premise: 'A station outside time',
    assetIds: ['station'],
    profiles: [
      { id: 'rani', kind: 'character', name: 'Rani', description: 'Station keeper', assetIds: ['rani-image'] },
      { id: 'robot', kind: 'supporting', name: 'Robot', description: 'Ticket inspector', assetIds: [] },
    ],
  },
  assetFolder: '/series',
  assets: [
    { id: 'station', name: 'station.png', fileName: 'station.png' },
    { id: 'rani-image', name: 'rani.png', fileName: 'rani.png' },
  ],
  episodes: [
    { seriesId: 'series', number: 1, projectId: 'p1', title: 'Lights on', lengthSec: 45, continuesFrom: null, approvedRecap: 'The lights are on.' },
    { seriesId: 'series', number: 2, projectId: 'p2', title: 'The platform', lengthSec: 45, continuesFrom: 1, approvedRecap: 'Rani found a ticket.' },
    { seriesId: 'series', number: 3, projectId: 'p3', title: 'New train', lengthSec: 45, continuesFrom: null, approvedRecap: null },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSeriesDetail).mockResolvedValue(detail);
  useApp.setState({ settings: { ...DEFAULT_SETTINGS, workingFolder: '/videos' } });
});

async function openEpisodeForm() {
  const user = userEvent.setup();
  render(<Series id={detail.series.id} />);
  await user.click(await screen.findByRole('button', { name: 'Create episode with AI' }));
  const form = within(screen.getByRole('dialog'));
  await user.type(form.getByLabelText('Episode title'), 'The last train');
  await user.type(form.getByLabelText('Episode direction'), 'Look for the missing train.');
  return { form, user };
}

describe('series episode creation', () => {
  it('starts a new story with the recurring cast and chosen assets after a one-episode override', async () => {
    const { form, user } = await openEpisodeForm();
    await user.click(form.getByText('Customize characters, locations, and assets'));
    expect(form.getByRole('heading', { name: 'Main characters' })).toBeVisible();
    expect(form.getByRole('button', { name: 'Add main character' })).toBeEnabled();
    expect(form.getByRole('heading', { name: 'Supporting characters' })).toBeVisible();
    await user.click(form.getByRole('button', { name: 'Remove profile Robot' }));
    await user.click(form.getByRole('button', { name: 'Create episode with AI' }));
    await waitFor(() => expect(startTopic).toHaveBeenCalledWith(
      { title: 'The last train', lengthSec: 45, kind: 'explainer' },
      expect.objectContaining({
        episode: {
          seriesId: 'series', continuesFrom: null, lengthSec: 45, direction: 'Look for the missing train.',
          assetIds: ['station'], profiles: [detail.series.profiles[0]],
        },
      }),
    ));
    expect(detail.series.profiles).toHaveLength(2);
  });

  it('defaults to the newest approved source and allows a different approved episode', async () => {
    const { form, user } = await openEpisodeForm();
    await user.click(form.getByRole('radio', { name: 'Continue story' }));
    const source = form.getByRole('combobox', { name: 'Continue from' });
    expect(source).toHaveValue('2');
    expect(within(source).getAllByRole('option')).toHaveLength(2);
    await user.selectOptions(source, '1');
    await user.click(form.getByRole('button', { name: 'Create episode with AI' }));
    await waitFor(() => expect(startTopic).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        episode: expect.objectContaining({ continuesFrom: 1, assetIds: ['station'], profiles: detail.series.profiles }),
      }),
    ));
  });
});
