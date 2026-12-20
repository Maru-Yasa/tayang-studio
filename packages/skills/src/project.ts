import { SERIES_CONTEXT_FILE, SERIES_RECAP_END, SERIES_RECAP_START, slugify, type Project, type Settings, type Style, type VideoLanguage } from '@tayang/shared';
import { AI_ASSETS_RULE, FOREGROUND_RULE, LAYERS_RULE, POST_RULE, RENDERS_RULE, STYLE_REFS_DIR, frameCheckPrompt } from './frameCheck';

const LANGUAGE: Record<VideoLanguage, string> = { id: 'Indonesian', en: 'English' };

/** Sent before a project chat's prompt when the frame check is turned off in Settings. */
export const SKIP_FRAME_CHECK = 'Skip the frame check this time.';

export const THREE_TRANSPARENCY_RULE =
  'Three.js 2D sprite/cutout rule (critical for cloud GPU `angle-egl`): on `<planeGeometry>` / `<meshBasicMaterial>` / `<meshStandardMaterial>` using `CanvasTexture` or transparent PNGs, NEVER combine `transparent` + `alphaTest` with default `depthWrite: true` (causes dark/striped rectangular boxes and depth-fighting on cloud render). For crisp 2D character/sprite cutouts, either omit `transparent` and use pure `alphaTest={0.5}` (cutout without blending), or set `transparent` together with `depthWrite={false}` (and `ctx.clearRect(0, 0, w, h)`). For floor shadows, decals, and light pools, always set `depthWrite={false}` and a slight Y offset / `polygonOffset`.';

export const SERIES_EPISODE_RULE = `Read ${SERIES_CONTEXT_FILE} before planning or editing this episode. Follow its premise and episode direction. Profile kind "character" marks a main character, "supporting" marks a supporting character, and "setting" marks a location. Build the story around the selected main characters. Profiles link to assets by ID. Use the existing files directly when their corresponding elements appear. CRITICAL CHARACTER & STYLE CONSISTENCY: If referenceImages or referenceCode are present in ${SERIES_CONTEXT_FILE} (copied locally into series-refs/ and series-refs/code/), you MUST open and visually inspect the reference images in series-refs/ AND read the previous episode's character/sprite/style code in series-refs/code/ BEFORE writing any code or generating any images. Reuse or directly copy and adapt the previous episode's exact character drawing code, proportions, facial features, outfit, color palette, outline thickness, and rendering technique — NEVER redesign recurring characters from scratch even if you are a different agent or model. If previousEpisodeAssets is present, you may also inspect and copy reusable visual assets from previous episodes into this project folder when they fit. If previousStyleId is present and no new style was selected, keep the visual style consistent with previous episodes. If previousEpisode is present, continue from its approved recap. If previousEpisode is null, write a self-contained story. Use the context file at authoring time and keep the composition runnable with the copied visual assets alone. Whenever you finish creating or updating this episode's story or video, include a concise continuity recap (what happened, the characters' current situation, and unresolved plot points) in the video's language at the end of your reply, inside a plain-text code block with ${SERIES_RECAP_START} and ${SERIES_RECAP_END} on separate lines.`;

const NOTE_LABELS: [keyof Style['notes'], string][] = [
  ['camera', 'Camera'],
  ['pacing', 'Pacing'],
  ['type', 'Type'],
  ['color', 'Color'],
  ['captions', 'Captions'],
  ['transitions', 'Transitions'],
];

/** The style's prompt followed by one `Label: note` line per non-empty aspect. */
/** Where Tayang copies a style's reference frames in the project: style-refs/<file name>. */
export const projectRefs = (style: Style | null): string[] =>
  (style?.references ?? []).map((p) => `${STYLE_REFS_DIR}/${p.split(/[\\/]/).pop()}`);

function styleSection(style: Style): string {
  const notes = NOTE_LABELS.flatMap(([k, label]) => {
    const v = style.notes[k]?.trim();
    return v ? [`${label}: ${v}`] : [];
  });
  const refs = projectRefs(style);
  return [
    `Style: ${style.name}`,
    style.prompt,
    ...notes,
    ...(style.build?.trim() ? [`How to build this look: ${style.build.trim()}`] : []),
    ...(style.palette?.length ? [`Palette: ${style.palette.join(', ')}`] : []),
    ...(refs.length
      ? [
          `Reference contact sheets: ${refs.join(', ')}. Each is a 4x3 grid of frames from the source video in time order (left to right, top to bottom); together they show the whole video. Open them all before you start and keep them open: your frames must look like them (rendering technique, characters, palette, lighting, camera, captions, pacing). Match the look, never copy their content.`,
        ]
      : []),
  ].join('\n');
}

/** The GPU encoding flags Tayang adds to renders (see `media::accelerate` in the desktop app). */
export const HYPERFRAMES_GPU_FLAG = '--gpu';
export const REMOTION_GPU_FLAG = '--hardware-acceleration=if-possible';

/** The project's AGENTS.md. The quality loop is only included when `settings.frameCheck` is on. */
export function buildProjectBrief(
  p: Project,
  style: Style | null,
  settings: Pick<Settings, 'fps' | 'frameCheck' | 'renderAcceleration' | 'renderTarget'>,
  options: { seriesEpisode?: boolean } = {},
): string {
  // GPU encoding unless the user picked the CPU; both tools fall back to the CPU without a GPU encoder.
  const gpu = settings.renderAcceleration !== 'cpu';
  const cloud = settings.renderTarget === 'cloud';
  const hfFlag = gpu ? ` ${HYPERFRAMES_GPU_FLAG}` : '';
  const rmFlag = gpu ? ` ${REMOTION_GPU_FLAG}` : '';
  const template = !!style?.template;
  // A copied style decides its own engine; only a template's own toolchain overrides it.
  const remotion = !template && style?.engine === 'remotion';
  const renderInstruction = cloud
    ? [
        '- Render target is Cloud: do NOT run a full video render locally (`hyperframes render` / `remotion render`). Make sure `tayang.json` includes `"engine": "hyperframes"` or `"engine": "remotion"` (with `"render"` as an argv array ending in `"{output}"`) and the entry composition is ready so Tayang can render the final video in the cloud.',
        '- Cloud render compatibility: only use packages supported by the cloud worker — for HyperFrames pin `hyperframes` to `0.9.89` (or `^0.9.89`, never `0.10.x`+); for Remotion use `remotion` / `@remotion/*` `4.0.539`, `react` / `react-dom` `19.2.0`, `three` `0.187.0`, `@react-three/fiber` `9.8.2`.',
      ]
    : template
      ? [
          '- When a version is ready, render it with the command in tayang.json so Tayang can show it.' +
            (gpu
              ? ` When that command is a HyperFrames render add \`${HYPERFRAMES_GPU_FLAG}\`, and when it is a Remotion render add \`${REMOTION_GPU_FLAG}\`: the user picked GPU encoding.`
              : ` Encode on the CPU: leave out \`${HYPERFRAMES_GPU_FLAG}\` and \`--hardware-acceleration\`, the user picked it.`),
        ]
      : remotion
        ? [
            `- When a version is ready, render it with \`npx remotion render <entry> <composition> renders/${p.slug || slugify(p.title)}-<n>.mp4${rmFlag}\` so Tayang can show it.`,
          ]
        : [
            `- When a version is ready, render it with \`npx -y hyperframes@0.9.89 render --output renders/${p.slug || slugify(p.title)}-<n>.mp4${hfFlag}\` so Tayang can show it.`,
          ];
  const lines = [
    `# ${p.title}`,
    '',
    '## Project',
    `- Kind: ${p.kind}`,
    `- Format: ${p.format}, ${settings.fps} fps`,
    `- Video language: ${LANGUAGE[p.language]}. All on-screen text and voice-over are in ${LANGUAGE[p.language]}.`,
    '',
    ...(options.seriesEpisode ? ['## Series episode', SERIES_EPISODE_RULE, ''] : []),
    '## How to work',
    template
      ? '- Follow STYLE.md for the toolchain; install and render with the commands in tayang.json.'
      : remotion
        ? '- Build it with Remotion in this folder (set it up with npm if it is not there yet, with @remotion/cli installed locally, and the entry point at src/index.ts). For a 3D look add three and @remotion/three and build the world in three.js inside Remotion. Register the composition you render first in the root: Tayang\'s live preview plays the first one, so the user can watch the video before it is rendered.'
        : '- Use HyperFrames (`npx hyperframes`) to build and render the video.',
    '- Keep all files in this folder. Do not write outside it.',
    `- ${FOREGROUND_RULE}`,
    `- ${RENDERS_RULE}`,
    `- ${LAYERS_RULE}`,
    `- ${POST_RULE}`,
    `- ${AI_ASSETS_RULE}`,
    ...(style?.engine === 'remotion' ? [`- ${THREE_TRANSPARENCY_RULE}`] : []),
    ...renderInstruction,
    '',
    '## Style',
    style ? styleSection(style) : 'No style selected. Choose a clean, readable look and keep it consistent.',
    ...(style?.template
      ? [
          '',
          `This project starts from the ${style.name} template. Read STYLE.md first, then run the install command in tayang.json once. Render with the command in tayang.json.`,
        ]
      : []),
    '',
    ...(settings.frameCheck
      ? ['## Quality loop', frameCheckPrompt({ engine: style?.engine === 'remotion' ? 'remotion' : 'hyperframes', references: projectRefs(style).length > 0 }), '']
      : []),
  ];
  return lines.join('\n');
}
