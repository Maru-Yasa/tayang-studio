import {
  SERIES_CONTEXT_FILE, SERIES_RECAP_END, SERIES_RECAP_START,
  type AgentId, type ChatMessage, type MessagePart, type SeriesDetail, type Style, type VideoKind, type VideoLanguage,
} from '@tayang/shared';
import { buildSeriesEpisodeIdeasPrompt } from '@tayang/skills';
import { i18n } from '@/i18n';
import { approveEpisodeRecap, createChat, getSeriesDetail, listChats, listProjects, listStyles } from '@/lib/ipc';
import { useApp } from '@/state/app';
import { useChat } from '@/state/chat';

const KINDS: VideoKind[] = ['explainer', 'promo', 'quote', 'news', 'tutorial', 'data', 'event'];
const SERIES_CHAT_KEY = 'tayang:series-chats';

export interface SeriesChatMeta {
  seriesId: string;
  continuesFrom: number | null;
}

const seriesChats = new Map<string, SeriesChatMeta>();

export function rememberSeriesChat(chatId: string, meta: SeriesChatMeta) {
  seriesChats.set(chatId, meta);
  try {
    const raw = localStorage.getItem(SERIES_CHAT_KEY);
    const map: Record<string, SeriesChatMeta | string> = raw ? JSON.parse(raw) : {};
    map[chatId] = meta;
    localStorage.setItem(SERIES_CHAT_KEY, JSON.stringify(map));
  } catch { /* ignore storage errors */ }
}

export function seriesForChat(chatId: string): SeriesChatMeta | undefined {
  const hit = seriesChats.get(chatId);
  if (hit) return hit;
  try {
    const raw = localStorage.getItem(SERIES_CHAT_KEY);
    const map: Record<string, SeriesChatMeta | string> = raw ? JSON.parse(raw) : {};
    const entry = map[chatId];
    if (!entry) return undefined;
    return typeof entry === 'string' ? { seriesId: entry, continuesFrom: null } : entry;
  } catch {
    return undefined;
  }
}

export function recapFromMessages(messages: ChatMessage[]): string {
  for (const message of [...messages].reverse()) {
    if (message.role !== 'agent') continue;
    const text = message.parts.flatMap((part) => part.type === 'text' ? [part.text] : []).join('');
    const start = text.lastIndexOf(SERIES_RECAP_START);
    if (start < 0) continue;
    const contentStart = start + SERIES_RECAP_START.length;
    const end = text.indexOf(SERIES_RECAP_END, contentStart);
    const recap = end >= 0 ? text.slice(contentStart, end).trim() : '';
    if (recap) return recap;
  }
  return '';
}

export async function episodeChat(projectId: string) {
  const [chat] = await listChats(projectId);
  if (!chat) throw new Error(i18n.t('series.missingChat'));
  useChat.getState().rememberChat(chat);
  return chat;
}

export async function loadRecapDraft(projectId: string): Promise<{ draft: string; busy: boolean }> {
  const chat = await episodeChat(projectId);
  await useChat.getState().load(chat.id);
  const state = useChat.getState();
  return {
    draft: recapFromMessages(state.messages[chat.id] ?? []),
    busy: Boolean(state.streaming[chat.id]),
  };
}

export async function syncEpisodeRecaps(detail: SeriesDetail): Promise<SeriesDetail> {
  const episodes = await Promise.all(
    detail.episodes.map(async (ep) => {
      if (ep.approvedRecap || !ep.projectId) return ep;
      try {
        const { draft } = await loadRecapDraft(ep.projectId);
        if (!draft) return ep;
        await approveEpisodeRecap(ep.seriesId, ep.number, draft);
        return { ...ep, approvedRecap: draft };
      } catch {
        return ep;
      }
    }),
  );
  return { ...detail, episodes };
}

export async function askForRecap(projectId: string): Promise<string> {
  const chat = await episodeChat(projectId);
  const store = useChat.getState();
  store.listen();
  await store.load(chat.id);
  if (useChat.getState().streaming[chat.id]) throw new Error(i18n.t('series.chatBusy'));
  const message: MessagePart = { type: 'text', text: i18n.t('series.askRecapMessage') };
  const instructions: MessagePart = {
    type: 'text',
    // i18n-ignore: directions sent to the agent, which writes the recap in the video's language
    text: `Use the latest completed story, script or composition in this project. Read project files if needed, including ${SERIES_CONTEXT_FILE} for orientation. Summarize what actually happened, the characters' current situation and unresolved plot points. Use the video's language. In a plain-text code block, put ${SERIES_RECAP_START} and ${SERIES_RECAP_END} on separate lines around the recap. If nothing has been written for this episode yet, say so without using those tags. This is a text reply only. Leave project files and renders alone.`,
  };
  const err = await useChat.getState().send(chat.id, [message], {
    agentId: chat.agentId,
    job: null,
    keepAttachments: true,
    promptParts: [instructions, message],
  });
  if (err) throw new Error(err);
  const recap = recapFromMessages(useChat.getState().messages[chat.id] ?? []);
  if (!recap) throw new Error(i18n.t('series.noRecapDraft'));
  return recap;
}

export async function startSeriesEpisodeIdeaChat(opts: {
  seriesId: string;
  continuesFrom: number | null;
  agent: AgentId;
  language: VideoLanguage;
  styleId?: string | null;
}): Promise<string> {
  const detail = await syncEpisodeRecaps(await getSeriesDetail(opts.seriesId));
  const synced = await listStyles().catch(() => [] as Style[]);
  let inheritedStyle = opts.styleId ?? null;
  if (!inheritedStyle && detail.episodes.length > 0) {
    const projects = await listProjects().catch(() => []);
    for (const ep of [...detail.episodes].reverse()) {
      if (!ep.projectId) continue;
      const proj = projects.find((p) => p.id === ep.projectId);
      if (proj?.styleId) {
        inheritedStyle = proj.styleId;
        break;
      }
    }
  }
  const sourceEp = opts.continuesFrom !== null
    ? detail.episodes.find((ep) => ep.number === opts.continuesFrom && ep.approvedRecap)
    : undefined;
  const continuesFrom = sourceEp ? sourceEp.number : null;
  const nextNumber = (detail.episodes.at(-1)?.number ?? 0) + 1;
  const existingTitles = detail.episodes.map((ep) => ep.title);
  const epChat = await createChat(null, opts.agent, detail.series.name);
  rememberSeriesChat(epChat.id, { seriesId: detail.series.id, continuesFrom });
  useChat.getState().rememberChat(epChat);
  const userMessage = continuesFrom !== null
    ? i18n.t('chat.suggestEpisodeContinue', { name: detail.series.name, episode: continuesFrom })
    : nextNumber === 1
      ? i18n.t('chat.suggestEpisodeTitles', { name: detail.series.name })
      : i18n.t('chat.suggestEpisodeNew', { name: detail.series.name });
  void useChat.getState().send(
    epChat.id,
    [{ type: 'text', text: userMessage }],
    {
      agentId: opts.agent,
      promptParts: [
        {
          type: 'text',
          text: buildSeriesEpisodeIdeasPrompt(
            detail.series,
            KINDS,
            opts.language,
            synced.map((s) => ({ id: s.id, name: s.name })),
            inheritedStyle,
            {
              continuesFrom: sourceEp && sourceEp.approvedRecap
                ? { number: sourceEp.number, title: sourceEp.title, recap: sourceEp.approvedRecap }
                : null,
              existingTitles,
              nextNumber,
            },
          ),
        },
      ],
    },
  );
  useApp.getState().navigate({
    name: 'chat',
    chatId: epChat.id,
    seriesId: detail.series.id,
    ...(inheritedStyle ? { styleId: inheritedStyle } : {}),
  });
  return epChat.id;
}
