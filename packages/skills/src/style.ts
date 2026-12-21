import type { Style, StyleAspect, VideoKind, VideoLanguage } from '@tayang/shared';

export const VIDEO_KINDS: VideoKind[] = ['explainer', 'promo', 'quote', 'news', 'tutorial', 'data', 'event'];
const ASPECTS: StyleAspect[] = ['camera', 'pacing', 'type', 'color', 'captions', 'transitions'];

function firstJsonBlock(text: string): string | null {
  const m = /```json\s*\n([\s\S]*?)```/.exec(text);
  return m ? m[1]! : null;
}

export interface TopicStyleRef {
  id: string;
  name: string;
}

/** Used when no styles are synced yet. */
export const DEFAULT_TOPIC_STYLES: TopicStyleRef[] = [
  { id: 'atlas-journey', name: 'Atlas journey' },
  { id: 'cartoon-3d-world', name: 'Cartoon 3D world' },
  { id: 'cartoon-3d-what-if', name: 'Cartoon 3D what-if' },
];

const STYLE_FIT: Record<string, string> = {
  'atlas-journey': 'places, routes, borders and trade',
  'cartoon-3d-world': 'short true stories',
  'cartoon-3d-what-if': '"What if you…" escalations',
};

/** What every topic must be: something Tayang can make in code. Shared by the ideas and autopilot prompts. */
export const MOTION_RULES = [
  '- Tayang makes videos built entirely in code, as motion design or animation: kinetic type, charts and data, maps and globes, illustrated or cartoon 3D worlds, diagrams.',
  "- Never suggest anything that needs filming, a camera, real footage, screen recordings, stock video of real people, a presenter, or a real person's likeness or voice.",
  '- Pick motion-design-friendly topics: explainers, "why" and "how" questions, data and comparisons, history and geography, science what-ifs, product or promo messages told with type and illustration.',
];
export const FACTS_RULE = '- Facts must be real and checkable. No made-up numbers.';

/** How the agent starts a picked video: Tayang's local endpoint (see the desktop's ai_proxy.rs). */
export const VIDEO_CALL = [
  'curl -s -X POST "$TAYANG_AI_URL/video" -H "Authorization: Bearer $TAYANG_AI_TOKEN" -H "Content-Type: application/json" --data-binary @- <<\'EOF\'',
  '{"title":"<the idea title>","kind":"<kind>","lengthSec":<seconds>,"styleId":"<style id or empty>","notes":"<or empty>"}',
  'EOF',
].join('\n');

export const SERIES_CALL =
  `curl -s -X POST "$TAYANG_AI_URL/series" -H "Authorization: Bearer $TAYANG_AI_TOKEN" -d '{"name":"<series name>","premise":"<1-2 sentence premise>","profiles":[{"kind":"character","name":"<name>","description":"<visual & personality description>"},{"kind":"setting","name":"<location>","description":"<visual description>"}],"styleId":"<style id or empty>"}'`;

export function buildSeriesIdeasPrompt(
  kinds: VideoKind[],
  language: VideoLanguage,
  styles: TopicStyleRef[] = DEFAULT_TOPIC_STYLES,
): string {
  const lang = language === 'id' ? 'Indonesian' : 'English';
  const list = styles.length ? styles : DEFAULT_TOPIC_STYLES;
  return [
    `Help the user design a new video series step by step. Write everything in ${lang}. Allowed kinds: ${kinds.join(', ')}.`,
    '',
    'Rules for every concept:',
    ...MOTION_RULES,
    '- Available styles (pick the best fit or leave styleId empty):',
    ...list.map((s) => `  - ${s.name} (styleId "${s.id}")${STYLE_FIT[s.id] ? `: best for ${STYLE_FIT[s.id]}` : ''}`),
    '',
    'Follow these 3 steps in order (NEVER skip Step 2):',
    'Step 1 — Series topic ideas:',
    `  - Write 3 distinct series concepts clearly in normal chat text in ${lang} (each with series name + 1-2 sentence premise) so the user can read them in the conversation.`,
    '  - Then ask the user to pick one (or suggest their own) using your tool for asking the user (Claude Code: AskUserQuestion; opencode: question; Codex: request_user_input), or numbered if you have no such tool.',
    'Step 2 — Characters, supporting cast, locations & style (AFTER the user picks a topic):',
    `  - Do NOT call POST /series yet.`,
    `  - Propose the series cast and world clearly in normal chat text in ${lang}: main character(s) (kind "character"), optional supporting character(s) (kind "supporting"), main setting/location(s) (kind "setting") with concise visual & personality descriptions, and the recommended visual style.`,
    '  - Ask the user whether they agree or want to tweak any character, location, or style (using your question tool with an approve option and a tweak option).',
    'Step 3 — Create the series (ONLY AFTER the user agrees on the series, characters, and locations):',
    '  - Call:',
    `    ${SERIES_CALL}`,
    '  - Reply with one short confirmation line and end your turn: Tayang will automatically create the series and open a new chat to recommend Episode 1 titles.',
    '  - Never write raw JSON for the user to copy.',
  ].join('\n');
}

export function buildSeriesEpisodeIdeasPrompt(
  series: { id?: string; name: string; premise: string; profiles: { kind: string; name: string; description: string }[] },
  kinds: VideoKind[],
  language: VideoLanguage,
  styles: TopicStyleRef[] = DEFAULT_TOPIC_STYLES,
  styleId?: string | null,
  options?: {
    continuesFrom?: { number: number; title: string; recap: string } | null;
    existingTitles?: string[];
    nextNumber?: number;
  },
): string {
  const lang = language === 'id' ? 'Indonesian' : 'English';
  const list = styles.length ? styles : DEFAULT_TOPIC_STYLES;
  const epNum = options?.nextNumber ?? 1;
  const cont = options?.continuesFrom ?? null;
  const cast = series.profiles.length
    ? series.profiles.map((p) => `  - [${p.kind}] ${p.name}${p.description ? `: ${p.description}` : ''}`).join('\n')
    : '  - (none yet)';
  const continuesField = cont ? `,"continuesFrom":${cont.number}` : '';
  const videoCall = series.id
    ? `curl -s -X POST "$TAYANG_AI_URL/video" -H "Authorization: Bearer $TAYANG_AI_TOKEN" -d '{"title":"<the idea title>","kind":"<kind>","lengthSec":<seconds>,"styleId":"<style id or empty>","notes":"<episode story direction>","seriesId":"${series.id}"${continuesField}}'`
    : VIDEO_CALL;
  return [
    cont
      ? `The user wants 3 ideas for Episode ${epNum} of their series, CONTINUING the story from Episode ${cont.number}. Write everything in ${lang}. Allowed kinds: ${kinds.join(', ')}.`
      : `The user wants 3 ideas for a new standalone Episode ${epNum} of their series (fresh self-contained story using the same cast & setting). Write everything in ${lang}. Allowed kinds: ${kinds.join(', ')}.`,
    '',
    `Series: ${series.name}`,
    ...(series.premise ? [`Premise: ${series.premise}`] : []),
    'Characters & settings:',
    cast,
    ...(cont ? [`Continuing from Episode ${cont.number} ("${cont.title}"):`, `Recap: ${cont.recap}`] : []),
    ...(options?.existingTitles?.length
      ? [`Existing episodes (do not repeat): ${options.existingTitles.join(', ')}`]
      : []),
    ...(styleId ? [`Preferred styleId: "${styleId}"`] : []),
    '',
    'Rules:',
    ...MOTION_RULES,
    '- Available styles:',
    ...list.map((s) => `  - ${s.name} (styleId "${s.id}")${STYLE_FIT[s.id] ? `: best for ${STYLE_FIT[s.id]}` : ''}`),
    '',
    'How to reply:',
    `1. Write 3 compelling Episode ${epNum} title ideas clearly in normal chat text in ${lang} (title + 1-2 sentence story hook featuring the series characters and setting${cont ? ' and continuing directly from the recap' : ''}).`,
    '2. Ask the user to pick one using your tool for asking the user (Claude Code: AskUserQuestion; opencode: question; Codex: request_user_input), or numbered if you have no such tool.',
    `3. When the user picks one (or writes their own), start Episode ${epNum} by calling:`,
    `   ${videoCall}`,
    `   Put the 1-2 sentence Episode ${epNum} story direction in \`notes\` and use the series \`styleId\` if set. Then end your turn.`,
    '4. Never write raw JSON for the user to copy.',
  ].join('\n');
}

export function buildTopicIdeasPrompt(
  kinds: VideoKind[],
  language: VideoLanguage,
  styles: TopicStyleRef[] = DEFAULT_TOPIC_STYLES,
): string {
  const lang = language === 'id' ? 'Indonesian' : 'English';
  const list = styles.length ? styles : DEFAULT_TOPIC_STYLES;
  return [
    `Suggest exactly 3 topic ideas for short videos. Write them in ${lang}. Allowed kinds: ${kinds.join(', ')}.`,
    '',
    'Rules for every idea:',
    ...MOTION_RULES,
    '- Fit each idea to one of these styles, or to a plain kinetic-type explainer (empty styleId):',
    ...list.map((s) => `  - ${s.name} (styleId "${s.id}")${STYLE_FIT[s.id] ? `: best for ${STYLE_FIT[s.id]}` : ''}`),
    FACTS_RULE,
    '',
    'How to reply:',
    `1. Start with one short, friendly sentence in ${lang}, as normal text.`,
    '2. Then ask the user to pick one with your tool for asking the user (Claude Code: AskUserQuestion; opencode: question; Codex: request_user_input): one question, one option per idea, the title as the option and one line on why it works as a motion video as its description. Without such a tool, list the 3 ideas numbered and ask the user to reply with a number.',
    '3. When the user picks one (or writes their own), start it, then end your turn: Tayang makes the video in a new chat.',
    '   ```sh',
    ...VIDEO_CALL.split('\n').map((l) => `   ${l}`),
    '   ```',
    '   `notes`: only what the user said that the title does not say, in their words; never your own choices; or empty.',
    '4. Never write JSON or markup for the choice.',
  ].join('\n');
}

/** Shortest and longest video a topic may ask for, in seconds. */
export const TOPIC_LENGTH = { min: 5, max: 600 } as const;
export const clampTopicLength = (sec: number) => Math.min(TOPIC_LENGTH.max, Math.max(TOPIC_LENGTH.min, Math.round(sec)));

/** The longest `notes` a topic card may carry into the project chat. */
const NOTES_MAX = 600;

/**
 * What a pick_topic button press carries, or null when it has no title. `notes` are the user's own wishes
 * for the video that the title can't hold (no voice-over, a fact to include), passed on to the project chat.
 */
export function topicIdeaFromAction(
  context: Record<string, unknown>,
): { title: string; kind: VideoKind; lengthSec: number; styleId?: string; notes?: string; seriesId?: string; continuesFrom?: number | null } | null {
  const title = typeof context.title === 'string' ? context.title.trim() : '';
  if (!title) return null;
  const kind = VIDEO_KINDS.includes(context.kind as VideoKind) ? (context.kind as VideoKind) : 'explainer';
  const len = Number(context.lengthSec);
  const lengthSec = Number.isFinite(len) && len > 0 ? clampTopicLength(len) : 30;
  const styleId = typeof context.styleId === 'string' && context.styleId ? context.styleId : undefined;
  const notes = typeof context.notes === 'string' ? context.notes.trim().slice(0, NOTES_MAX) : '';
  const seriesId = typeof context.seriesId === 'string' && context.seriesId.trim() ? context.seriesId.trim() : undefined;
  const rawCont = context.continuesFrom;
  const continuesFrom = typeof rawCont === 'number' && Number.isInteger(rawCont) && rawCont > 0 ? rawCont : undefined;
  return {
    title,
    kind,
    lengthSec,
    ...(styleId ? { styleId } : {}),
    ...(notes ? { notes } : {}),
    ...(seriesId ? { seriesId } : {}),
    ...(continuesFrom !== undefined ? { continuesFrom } : {}),
  };
}

export function seriesFromAction(context: Record<string, unknown>): {
  name: string;
  premise: string;
  profiles: { kind: 'character' | 'supporting' | 'setting'; name: string; description: string }[];
  episodeTitle: string;
  episodeDirection: string;
  kind: VideoKind;
  lengthSec: number;
  styleId?: string;
} | null {
  const name = typeof context.name === 'string' ? context.name.trim() : '';
  if (!name) return null;
  const premise = typeof context.premise === 'string' ? context.premise.trim() : '';
  const rawProfiles = Array.isArray(context.profiles) ? context.profiles : [];
  const profiles = rawProfiles.flatMap((p) => {
    if (!p || typeof p !== 'object') return [];
    const rec = p as Record<string, unknown>;
    const pName = typeof rec.name === 'string' ? rec.name.trim() : '';
    if (!pName) return [];
    const kind: 'character' | 'supporting' | 'setting' =
      rec.kind === 'supporting' || rec.kind === 'setting' ? rec.kind : 'character';
    const description = typeof rec.description === 'string' ? rec.description.trim() : '';
    return [{ kind, name: pName, description }];
  });
  const episodeTitle = typeof context.episodeTitle === 'string' ? context.episodeTitle.trim() : '';
  const episodeDirection = typeof context.episodeDirection === 'string' ? context.episodeDirection.trim() : '';
  const kind = VIDEO_KINDS.includes(context.kind as VideoKind) ? (context.kind as VideoKind) : 'explainer';
  const len = Number(context.lengthSec);
  const lengthSec = Number.isFinite(len) && len > 0 ? clampTopicLength(len) : 45;
  const styleId = typeof context.styleId === 'string' && context.styleId ? context.styleId : undefined;
  return { name, premise, profiles, episodeTitle, episodeDirection, kind, lengthSec, ...(styleId ? { styleId } : {}) };
}

/** Agents that still answer with a ```json block: pull the ideas out and drop the block from the text. */
export function splitTopicJson(text: string): {
  text: string;
  ideas: { title: string; kind: VideoKind; lengthSec: number }[];
} {
  const m = /```json\s*\n([\s\S]*?)```/.exec(text);
  if (!m) return { text, ideas: [] };
  const ideas = parseTopicIdeas(text);
  if (!ideas.length) return { text, ideas: [] };
  const rest = (text.slice(0, m.index) + text.slice(m.index + m[0].length)).replace(/\n{3,}/g, '\n\n').trim();
  return { text: rest, ideas };
}

export function parseTopicIdeas(agentText: string): { title: string; kind: VideoKind; lengthSec: number }[] {
  const raw = firstJsonBlock(agentText);
  if (raw === null) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    const out: { title: string; kind: VideoKind; lengthSec: number }[] = [];
    for (const item of data) {
      if (
        !item || typeof item !== 'object' ||
        typeof item.title !== 'string' || !item.title ||
        !VIDEO_KINDS.includes(item.kind) ||
        typeof item.lengthSec !== 'number' || !Number.isFinite(item.lengthSec)
      ) {
        return [];
      }
      out.push({ title: item.title, kind: item.kind, lengthSec: clampTopicLength(item.lengthSec) });
    }
    return out;
  } catch {
    return [];
  }
}

export function buildStudyStylePrompt(url: string, outDir: string): string {
  // Paths are in backticks and quoted for the shell: the folder can contain spaces.
  const sep = outDir.includes('\\') && !outDir.includes('/') ? '\\' : '/';
  const base = outDir.replace(/[\\/]+$/, '');
  const stylePath = `${base}${sep}style.json`;
  const sheetsDir = `${base}${sep}sheets`;
  const sourceTemplate = `${base}${sep}source.%(ext)s`;
  return [
    `Study the visual style of this video so another agent can recreate the look faithfully: ${url}`,
    `1. Download it with \`yt-dlp\` into the folder \`"${outDir}"\`: \`yt-dlp -f "bv*[height<=1080]+ba/b[height<=1080]/b" -o "${sourceTemplate}" <the link>\`.`,
    `2. Make contact sheets so you can see the whole video at once: 48 frames sampled evenly across it, 4x3 per image, in time order (left to right, top to bottom). Get the duration with ffprobe, then: \`ffmpeg -i <source> -vf "fps=48/<duration>,scale=320:-2,tile=4x3" -frames:v 4 -q:v 4 "${sheetsDir}/sheet-%02d.jpg"\` (create \`"${sheetsDir}"\` first). If a moment needs a closer look, take a single full-size frame of it too.`,
    '3. Look at every sheet closely and describe the camera, pacing, type, color, captions and transitions. Use all the frames, not just the first ones: changes across the sheets are the pacing and the transitions.',
    `4. Write \`"${stylePath}"\` as: { "name": string, "notes": { "camera": string, "pacing": string, "type": string, "color": string, "captions": string, "transitions": string }, "prompt": string, "engine": "remotion" | "hyperframes", "build": string, "palette": string[] }.`,
    '   - "name": a short style name. "prompt": a few short lines of direct instructions for the look.',
    '   - "engine": "remotion" when the look needs a real 3D world, 3D or 2.5D characters, depth, lighting or a moving 3D camera (build it with Remotion plus three.js via @remotion/three); "hyperframes" when it is flat 2D motion graphics, kinetic type or illustration.',
    '   - "build": a concrete technical recipe a developer can follow to rebuild this look with that engine: how the world and characters are made (geometry, materials, toon or flat shading, outlines), lighting, the camera rig and its moves (lens, speed), how captions are drawn (font style, size as % of frame height, stroke, position) and how transitions are done. Be specific; this is what decides whether the copy looks right.',
    '   - "palette": 5 to 8 of the main colours as #RRGGBB, measured from the frames.',
    '5. Delete any single frames you took (keep the sheets folder). Leave source.* in place; Tayang makes its own contact sheets and a short preview from it, then deletes it.',
    'Copy the look, never the footage: no text, logos, characters\' names, music or clips from the source in the prompt or the recipe. The contact sheets are only for comparing the look.',
  ].join('\n');
}

/** `#abc` / `#AABBCC` as `#AABBCC`; anything else is dropped. */
function hex(c: string): string[] {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return [];
  const h = m[1]!.length === 3 ? [...m[1]!].map((x) => x + x).join('') : m[1]!;
  return [`#${h.toUpperCase()}`];
}

export function parseStyleResult(json: string, url: string): Omit<Style, 'id' | 'createdAt'> | null {
  try {
    const d: unknown = JSON.parse(json);
    if (!d || typeof d !== 'object') return null;
    const o = d as Record<string, unknown>;
    if (typeof o.name !== 'string' || !o.name.trim()) return null;
    if (typeof o.prompt !== 'string' || !o.prompt.trim()) return null;
    if (!o.notes || typeof o.notes !== 'object') return null;
    const notes: Partial<Record<StyleAspect, string>> = {};
    for (const a of ASPECTS) {
      const v = (o.notes as Record<string, unknown>)[a];
      if (typeof v === 'string' && v.trim()) notes[a] = v;
    }
    const engine = o.engine === 'remotion' || o.engine === 'hyperframes' ? o.engine : undefined;
    const build = typeof o.build === 'string' && o.build.trim() ? o.build.trim() : null;
    const palette = Array.isArray(o.palette) ? o.palette.flatMap((c) => (typeof c === 'string' ? hex(c) : [])).slice(0, 8) : [];
    return { name: o.name, source: 'copied', sourceUrl: url, notes, prompt: o.prompt, ...(engine ? { engine } : {}), build, palette };
  } catch {
    return null;
  }
}
