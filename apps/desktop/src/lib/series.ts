import {
  SERIES_CONTEXT_FILE, SERIES_RECAP_END, SERIES_RECAP_START,
  type ChatMessage, type MessagePart, type SeriesDetail,
} from '@tayang/shared';
import { i18n } from '@/i18n';
import { approveEpisodeRecap, listChats } from '@/lib/ipc';
import { useChat } from '@/state/chat';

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
