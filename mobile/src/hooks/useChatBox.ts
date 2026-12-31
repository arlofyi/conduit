/**
 * What a chat's message box holds: the text he is typing, kept on the phone as he types, and
 * the files picked for it. Send saves the message first and only then empties the box.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { useOutbox } from "../bridge/OutboxProvider";
import type { AttachSource } from "../components/Composer";
import { diag } from "../data/diagnostics";
import { pickFiles, pickPhotos, takePhoto, type Picked } from "../data/pickAttachments";
import { canSendWith, formatBytes, MAX_ATTACHMENTS, type Attachment } from "../logic/attachments";
import type { OutTarget } from "../logic/outbox";

const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

function chip(f: Picked): Attachment {
  const base = { id: newId(), name: f.name, kind: f.kind, uri: f.uri };
  if (f.tooBig === undefined) return { ...base, state: "ready" };
  return { ...base, state: "failed", error: `${formatBytes(f.tooBig)} is over the 10 MB limit for one file.` };
}

export interface ChatBox {
  draft: string;
  onDraft: (text: string) => void;
  attachments: readonly Attachment[];
  onAttach: (source: AttachSource) => Promise<void>;
  removeAttachment: (id: string) => void;
  /** save what is in the box as a message: its id once it is saved and the box is empty, else
   * null. `bare`: it may be empty (a new session with no first message) */
  send: (target: OutTarget, after?: string, bare?: boolean) => Promise<string | null>;
}

/** `key`: the chat's (`chatKeyOf`), or the new-session form's. */
export function useChatBox(key: string, secret = false): ChatBox {
  const { loaded, draft: saved, setDraft: save, send: queue, returned, takeReturned } = useOutbox();
  const [draft, setText] = useState(() => saved(key));
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  // The box as it is now, for a press that lands before the next render.
  const box = useRef({ draft, attachments, busy: false });
  box.current.draft = draft;
  box.current.attachments = attachments;

  // Another chat in the same screen, the saved drafts read after it opened, or a message he
  // took back: the store has the text.
  const shown = useRef(key);
  useEffect(() => {
    if (shown.current !== key) setAttachments([]);
    shown.current = key;
    setText(saved(key));
    const files = takeReturned(key);
    if (files.length > 0) setAttachments((l) => [...l, ...files.map(chip)].slice(0, MAX_ATTACHMENTS));
  }, [key, loaded, returned, saved, takeReturned]);

  const onDraft = useCallback(
    (text: string) => {
      setText(text);
      save(key, text, secret);
    },
    [key, save, secret],
  );

  const onAttach = useCallback(async (source: AttachSource) => {
    const room = MAX_ATTACHMENTS - box.current.attachments.length;
    if (room <= 0) {
      Alert.alert("That's the most for one message", `Send these ${MAX_ATTACHMENTS} first.`);
      return;
    }
    try {
      const picked =
        source === "photos" ? await pickPhotos(room) : source === "camera" ? [await takePhoto()].filter((x): x is Picked => !!x) : await pickFiles(room);
      if (shown.current === key) setAttachments((l) => [...l, ...picked.map(chip)]);
    } catch (e) {
      diag.error("attach", "pick.failed", e);
      Alert.alert("Couldn't attach that", e instanceof Error ? e.message : String(e));
    }
  }, [key]);
  const removeAttachment = useCallback((id: string) => setAttachments((l) => l.filter((a) => a.id !== id)), []);

  const send = useCallback(
    async (target: OutTarget, after?: string, bare = false) => {
      const b = box.current;
      if (b.busy || !(bare || canSendWith(b.draft, b.attachments))) return null;
      b.busy = true;
      try {
        const files = b.attachments.filter((a) => a.state === "ready").map((a) => ({ name: a.name, kind: a.kind, uri: a.uri }));
        const text = b.draft;
        const r = await queue(target, text, files, after);
        if (!r.ok) {
          Alert.alert("Not sent", `${r.error} Your message is still in the box.`);
          return null;
        }
        // A key pressed while it was being saved is the start of the next message.
        const rest = box.current.draft === text ? "" : box.current.draft;
        setText(rest);
        save(key, rest, secret);
        setAttachments([]);
        return r.id;
      } finally {
        box.current.busy = false;
      }
    },
    [key, queue, save, secret],
  );

  return { draft, onDraft, attachments, onAttach, removeAttachment, send };
}
