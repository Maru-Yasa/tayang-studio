import { describe, expect, it, vi, beforeEach } from 'vitest';

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
import { downloadCloudRender, type RenderJob } from '@/lib/cloud';

const job: RenderJob = {
  id: 'render-1', status: 'done', machine: 'gpu', progress: 1,
  declaredSeconds: 10, actualSeconds: 10, credits: 1, creditsRefunded: 0,
  error: null, videoUrl: 'https://example.test/old', createdAt: '', finishedAt: '',
};

beforeEach(() => invoke.mockReset());

describe('downloadCloudRender', () => {
  it('refreshes the URL after a network failure without starting a render', async () => {
    invoke.mockRejectedValueOnce('cloud:network')
      .mockResolvedValueOnce({ ...job, videoUrl: 'https://example.test/new' })
      .mockResolvedValueOnce('/renders/video.mp4');
    await expect(downloadCloudRender('project-1', job)).resolves.toBe('/renders/video.mp4');
    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      'cloud_render_download', 'cloud_render_get', 'cloud_render_download',
    ]);
    expect(invoke.mock.calls[2]?.[1]).toMatchObject({ videoUrl: 'https://example.test/new', renderId: job.id });
  });

  it('does not retry a non-network failure', async () => {
    invoke.mockRejectedValueOnce('cloud:bad-url');
    await expect(downloadCloudRender('project-1', job)).rejects.toBe('cloud:bad-url');
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
