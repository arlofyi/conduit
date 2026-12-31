/**
 * Joins the outbox (logic/outboxSync.ts, data/outboxFs.ts) to the connection and the screens.
 * One `OutboxSync` per paired computer; it hears the socket through `useLive().link`.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { Alert, AppState } from "react-native";
import { BgWatch } from "../../modules/bg-watch";
import { diag } from "../data/diagnostics";
import { outboxStore, savedFile } from "../data/outboxFs";
import { openSessionIds, privateSessionIds } from "../logic/offlineCache";
import { chatKeyOf, draftKeyOf, isWaiting, waitingText, type OutMsg, type OutTarget } from "../logic/outbox";
import { OutboxSync, type OutAct, type OutLink } from "../logic/outboxSync";
import { useLive } from "./LiveProvider";
import { rootChatSendMsg, spawnMsg } from "./protocol";

export interface PickedFile {
  name: string;
  kind: "image" | "file";
  uri: string;
}

export interface OutboxValue {
  /** saved messages have been read; before that a chat may be missing some */
  loaded: boolean;
  link: OutLink;
  /** save a message and send it when it can go. Only `ok` means the box may be cleared.
   * `after`: the newest time in the chat, for a computer that cannot confirm */
  send: (target: OutTarget, text: string, files?: PickedFile[], after?: string) => Promise<{ ok: true; id: string } | { ok: false; error: string }>;
  /** false: it could not be done, and he has been told why */
  act: (id: string, act: OutAct) => boolean;
  messagesFor: (key: string) => readonly OutMsg[];
  /** every message not settled yet, in order */
  all: readonly OutMsg[];
  /** still only on this phone */
  waiting: number;
  settle: (ids: readonly string[]) => void;
  draft: (key: string) => string;
  /** `secret`: a private session's words, never written down */
  setDraft: (key: string, text: string, secret?: boolean) => void;
  /** moves when a message he took back to change is in its chat's draft again */
  returned: number;
  /** the files that came back with it, once */
  takeReturned: (key: string) => PickedFile[];
}

const NONE: readonly OutMsg[] = [];
const Ctx = createContext<OutboxValue | null>(null);

export function OutboxProvider({ children }: { children: React.ReactNode }) {
  const { currentMac, link, view, upload, prompt } = useLive();
  const mac = currentMac?.deviceId ?? null;
  const [version, bump] = useReducer((n: number) => n + 1, 0);
  const [loadedMac, setLoadedMac] = useState<string | null>(null);
  const [returned, wake] = useReducer((n: number) => n + 1, 0);
  const cameBack = useRef(new Map<string, PickedFile[]>());
  const io = useRef({ upload, prompt });
  io.current = { upload, prompt };

  const sync = useMemo(() => {
    if (!mac) return null;
    return new OutboxSync({
      mac,
      store: outboxStore,
      send: link.send,
      upload: async (sessionId, file) => {
        const data = await savedFile(outboxStore.uriOf(mac, file));
        if (data === null) return { ok: false, error: `${file.name} is no longer on this phone.` };
        return io.current.upload(sessionId, file.name, data);
      },
      legacy: (m, text) => {
        if (m.target.t === "session") return io.current.prompt(m.target.id, text);
        if (m.target.t === "chat") return link.send(rootChatSendMsg(m.target.id, text));
        return link.send(spawnMsg(m.target.projectId, text, m.target.agent, m.target.name, m.target.account));
      },
      toBox: (m) => {
        // Into the draft, not a screen: the computer may let go of it after he has left the chat.
        const key = draftKeyOf(m);
        const typed = outboxStore.draft(mac, key);
        outboxStore.setDraft(mac, key, typed.trim() ? `${m.text}\n\n${typed}` : m.text);
        const files = m.files.map((f) => ({ name: f.name, kind: f.kind, uri: outboxStore.uriOf(mac, f) }));
        cameBack.current.set(key, [...(cameBack.current.get(key) ?? []), ...files]);
        wake();
      },
      refused: (why) => Alert.alert("Couldn't send it again", why),
      changed: bump,
      now: () => Date.now(),
    });
  }, [mac, link]);

  useEffect(() => {
    if (!sync || !mac) return;
    let live = true;
    void outboxStore.load(mac).then(({ unreadable }) => {
      if (!live) return;
      // Named, never their contents.
      if (unreadable.length > 0) diag.warn("outbox", "unreadable", undefined, unreadable.join(", "));
      setLoadedMac(mac);
    });
    const stop = link.listen({
      ready: (supports) => sync.connected(supports),
      dropped: () => {
        sync.dropped();
        bump();
      },
      states: (items) => sync.states(items),
    });
    return () => {
      live = false;
      stop();
      sync.dropped();
      outboxStore.flushDrafts();
    };
  }, [sync, mac, link]);

  useEffect(() => {
    if (!sync || !view) return;
    sync.nowPrivate(privateSessionIds(view), openSessionIds(view));
    bump();
  }, [sync, view]);

  const { all, byKey } = useMemo(() => {
    const all: readonly OutMsg[] = sync?.messages() ?? NONE;
    const byKey = new Map<string, OutMsg[]>();
    for (const m of all) byKey.set(chatKeyOf(m), [...(byKey.get(chatKeyOf(m)) ?? []), m]);
    return { all, byKey };
    // `version` is what says the store changed; it holds the messages, not React.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sync, version, loadedMac]);

  // Leaving the app: what he typed is on disk before the system can close it, and messages that
  // cannot go while it is closed say so, once and without a sound (Android).
  const waiting = all.filter(isWaiting).length;
  const waitingRef = useRef(waiting);
  waitingRef.current = waiting;
  useEffect(() => {
    BgWatch?.hideWaiting?.();
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") BgWatch?.hideWaiting?.();
      else outboxStore.flushDrafts();
      const text = waitingText(waitingRef.current);
      if (s === "background" && text) BgWatch?.showWaiting?.(text);
    });
    return () => sub.remove();
  }, []);

  const send = useCallback<OutboxValue["send"]>(
    async (target, text, files = [], after) => {
      if (!sync) return { ok: false, error: "Pair with a computer first." };
      const r = await sync.add({ target, text: text.trim(), files, after });
      if (r.ok) diag.count("messagesSent");
      else diag.warn("outbox", "save.refused");
      return r;
    },
    [sync],
  );
  const act = useCallback<OutboxValue["act"]>(
    (id, a) => {
      const why = sync?.act(id, a) ?? null;
      if (why) Alert.alert("Couldn't do that yet", why);
      return why === null;
    },
    [sync],
  );
  const messagesFor = useCallback((key: string) => byKey.get(key) ?? NONE, [byKey]);
  const settle = useCallback((ids: readonly string[]) => sync?.settle(ids), [sync]);
  const draft = useCallback((key: string) => (mac ? outboxStore.draft(mac, key) : ""), [mac]);
  const setDraft = useCallback((key: string, text: string, secret = false) => {
    if (mac) outboxStore.setDraft(mac, key, text, secret);
  }, [mac]);
  const takeReturned = useCallback((key: string) => {
    const files = cameBack.current.get(key) ?? [];
    cameBack.current.delete(key);
    return files;
  }, []);
  const linkState = sync?.link ?? "off";
  const loaded = mac !== null && loadedMac === mac;

  const value = useMemo<OutboxValue>(
    () => ({ loaded, link: linkState, send, act, messagesFor, all, waiting, settle, draft, setDraft, returned, takeReturned }),
    [loaded, linkState, send, act, messagesFor, all, waiting, settle, draft, setDraft, returned, takeReturned],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useOutbox(): OutboxValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useOutbox must be used within an OutboxProvider");
  return v;
}
