import { invoke } from '@tauri-apps/api/core';
import type { CreatePostResponse, PostDetails, RedeemResponse, SocialAccount, SocialPlatform, UsageResponse } from '@tayang/shared';

/** What a cloud call can fail with: the kebab-case `CloudError` from Rust, or `other`. */
export type CloudErrorCode =
  | 'signed-out'
  | 'plan-required'
  | 'quota-exceeded'
  | 'unavailable'
  | 'provider'
  | 'not-found'
  | 'in-progress'
  | 'already-posted'
  | 'invalid'
  | 'network'
  | 'server'
  | 'bad-url'
  | 'too-large'
  | 'invalid-code'
  | 'code-expired'
  | 'code-used'
  | 'already-redeemed'
  | 'device-used'
  | 'rate-limited'
  | 'other';

const CODES = new Set<CloudErrorCode>([
  'signed-out', 'plan-required', 'quota-exceeded', 'unavailable', 'provider', 'not-found', 'in-progress',
  'already-posted', 'invalid', 'network', 'server', 'bad-url', 'too-large',
  'invalid-code', 'code-expired', 'code-used', 'already-redeemed', 'device-used', 'rate-limited',
]);

/** `cloud:plan-required` → `plan-required`; anything else is `other`. */
export function cloudErrorCode(e: unknown): CloudErrorCode {
  const m = /^cloud:([a-z-]+)$/.exec(e instanceof Error ? e.message : String(e));
  return m && CODES.has(m[1] as CloudErrorCode) ? (m[1] as CloudErrorCode) : 'other';
}

export const cloudUsage = () => invoke<UsageResponse>('cloud_usage');
/** Redeems a gift code for the signed-in account; Rust adds this computer's hashed id. */
export const redeemGiftCode = (code: string) => invoke<RedeemResponse>('redeem_gift_code', { code });
export const socialAccounts = () => invoke<{ accounts: SocialAccount[] }>('social_accounts').then((r) => r.accounts ?? []);
/** Opens the platform's sign-in page in the browser. */
export const socialConnect = (platform: SocialPlatform) => invoke<void>('social_connect', { platform });
export const socialDisconnect = (id: string) => invoke<void>('social_disconnect', { id });
/** Uploads the project's latest render and posts it; pass the same `clientRequestId` to retry. */
export const socialPost = (o: { projectId: string; title?: string | null; caption: string; accountIds: string[]; scheduledAt: string | null; clientRequestId: string }) =>
  invoke<CreatePostResponse>('social_post', o);
export const socialPostStatus = (postId: string) => invoke<PostDetails>('social_post_status', { postId });

export const PLATFORM_NAMES: Record<string, string> = {
  tiktok: 'TikTok',
  tiktok_business: 'TikTok Business',
  instagram: 'Instagram',
  youtube: 'YouTube',
  facebook: 'Facebook',
  x: 'X',
  threads: 'Threads',
  linkedin: 'LinkedIn',
  pinterest: 'Pinterest',
  bluesky: 'Bluesky',
};
export const platformName = (p: string) => PLATFORM_NAMES[p] ?? p;

// ---- cloud render (RunPod) ----

export interface RenderRequirements {
  engines: ['remotion', 'hyperframes'];
  maxSeconds: number;
  maxUploadBytes: number;
  secondsPerCredit: { cpu: number; gpu: number };
  remotionVersion: string;
  hyperframesVersion: string;
  packages: Record<string, string>;
  tayangJsonExample: { engine: 'remotion'; render: string[] };
  hyperframesTayangJsonExample: { engine: 'hyperframes'; render: string[] };
}

export interface RenderQuote {
  machine: 'cpu' | 'gpu';
  machineReason: string;
  credits: number;
  creditsLeft: number;
}

export interface RenderJob {
  id: string;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  machine: 'cpu' | 'gpu';
  progress: number | null;
  declaredSeconds: number;
  actualSeconds: number | null;
  credits: number;
  creditsRefunded: number;
  error: string | null;
  videoUrl: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export const cloudRenderReady = () => invoke<boolean>('cloud_render_ready');
export const cloudRenderUploadUrl = (sizeBytes: number) => invoke<{ uploadId: string; uploadUrl: string; expiresAt: string }>('cloud_render_upload_url', { sizeBytes });
export const cloudRenderQuote = (uploadId: string, declaredSeconds: number) => invoke<RenderQuote>('cloud_render_quote', { uploadId, declaredSeconds });
export const cloudRenderStart = (uploadId: string, declaredSeconds: number, composition?: string, clientRequestId?: string) =>
  invoke<{ render: RenderJob; creditsCharged: number }>('cloud_render_start', { uploadId, declaredSeconds, composition, clientRequestId });
export const cloudRenderGet = (renderId: string) => invoke<RenderJob>('cloud_render_get', { renderId });
export const cloudRenderList = (limit?: number, offset?: number) =>
  invoke<{ renders: RenderJob[]; total: number }>('cloud_render_list', { limit, offset });
export const cloudRenderCancel = (renderId: string) => invoke<RenderJob>('cloud_render_cancel', { renderId });

// Project folder zip creation (desktop-only, using Rust)
export const cloudRenderZip = (projectId: string) =>
  invoke<{ zipPath: string; sizeBytes: number; durationSec?: number | null }>('cloud_render_zip', { projectId });
export const cloudRenderUploadFile = (uploadUrl: string, filePath: string) => invoke<void>('cloud_render_upload_file', { uploadUrl, filePath });
export const cloudRenderDownload = (projectId: string, videoUrl: string, renderId: string) =>
  invoke<string>('cloud_render_download', { projectId, videoUrl, renderId });

/** Refresh the signed URL once after a network failure, without starting another render. */
export async function downloadCloudRender(projectId: string, job: RenderJob): Promise<string | null> {
  if (job.status !== 'done' || !job.videoUrl) return null;
  try {
    return await cloudRenderDownload(projectId, job.videoUrl, job.id);
  } catch (error) {
    if (cloudErrorCode(error) !== 'network') throw error;
    const fresh = await cloudRenderGet(job.id);
    if (fresh.status !== 'done' || !fresh.videoUrl) throw error;
    return cloudRenderDownload(projectId, fresh.videoUrl, fresh.id);
  }
}

export interface CloudRenderCallbacks {
  onQuote?: (quote: RenderQuote) => void;
  onJob?: (job: RenderJob) => void;
  pollMs?: number;
}

/**
 * Zips the project, uploads to R2, starts a cloud render, polls until completion,
 * and downloads the resulting MP4 into the project's local `renders/` folder.
 */
export async function runCloudRenderToLocal(
  projectId: string,
  declaredSeconds: number,
  callbacks?: CloudRenderCallbacks,
): Promise<{ job: RenderJob; localPath: string | null }> {
  if (!(await cloudRenderReady())) {
    throw new Error('cloud_unavailable');
  }
  const zip = await cloudRenderZip(projectId);
  const rawSeconds =
    declaredSeconds > 0
      ? declaredSeconds
      : zip.durationSec && zip.durationSec > 0
        ? Math.ceil(zip.durationSec)
        : 30;
  const seconds = Math.min(90, Math.max(1, rawSeconds));
  const upload = await cloudRenderUploadUrl(zip.sizeBytes);
  await cloudRenderUploadFile(upload.uploadUrl, zip.zipPath);
  const quote = await cloudRenderQuote(upload.uploadId, seconds);
  callbacks?.onQuote?.(quote);
  let job = (await cloudRenderStart(upload.uploadId, seconds, undefined, `cloud-${Date.now()}`)).render;
  callbacks?.onJob?.(job);

  const pollMs = callbacks?.pollMs ?? 2000;
  while (job.status === 'queued' || job.status === 'running') {
    await new Promise((r) => setTimeout(r, pollMs));
    job = await cloudRenderGet(job.id);
    callbacks?.onJob?.(job);
  }
  if (job.status !== 'done') {
    throw new Error(job.error ?? `Cloud render ${job.status}`);
  }
  const localPath = await downloadCloudRender(projectId, job);
  return { job, localPath };
}
