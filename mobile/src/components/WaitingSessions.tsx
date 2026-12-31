/** Messages the list has no row for, above it: new sessions the computer has not started yet,
 * and messages that need him whose chat is gone. Each says how far it got and what he can do,
 * like any other message. */
import React, { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useLive } from "../bridge/LiveProvider";
import { useOutbox } from "../bridge/OutboxProvider";
import { agentInfo } from "../logic/agents";
import { openSessionIds } from "../logic/offlineCache";
import { bubbleText, newSessionTitle, startingSessions, stateLine, withoutAPlace, type OutMsg, type StateLine } from "../logic/outbox";
import { useTheme } from "../theme/ThemeContext";
import { TYPE } from "../theme/type";
import { MessageState } from "./MessageState";

function Shown({ m, sub, agent, line, inset, onEdit }: { m: OutMsg; sub: string; agent: string; line: StateLine; inset: number; onEdit?: (m: OutMsg) => void }) {
  const { palette: p } = useTheme();
  const { act, link } = useOutbox();
  return (
    <View style={{ paddingHorizontal: inset, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: p.border }}>
      <Text style={{ fontSize: TYPE.body, fontWeight: "600", color: p.textBright }} numberOfLines={onEdit ? 1 : 3}>
        {onEdit ? newSessionTitle(m) : bubbleText(m)}
      </Text>
      <Text style={{ fontSize: TYPE.subhead, color: p.textMid }} numberOfLines={1}>
        {sub}
      </Text>
      <MessageState
        m={m}
        line={line}
        left
        info={{
          link,
          agent,
          onCopied: () => undefined,
          onAct: (id, a) => {
            if (act(id, a) && a === "edit") onEdit?.(m);
          },
        }}
      />
    </View>
  );
}

export function WaitingSessions({ inset, onEdit }: { inset: number; /** its words are going back into the form */ onEdit: (m: OutMsg) => void }) {
  const { all, link } = useOutbox();
  const { view } = useLive();
  return (
    <>
      {startingSessions(all).map((m) => {
        if (m.target.t !== "new") return null;
        const { projectId, agent: id } = m.target;
        const agent = agentInfo(id).label;
        const line = stateLine(m, { link, agent, forMs: Infinity });
        const project = view?.projects.find((x) => x.id === projectId)?.name ?? "A project that is gone";
        return <Shown key={m.id} m={m} sub={`${project} · ${agent} · ${line.problem ? "Not started" : "Waiting to start"}`} agent={agent} line={line} inset={inset} onEdit={onEdit} />;
      })}
    </>
  );
}

/** Messages that need him, for a chat that was deleted or turned private. There is nowhere to
 * send them again, so he can copy the words or let them go. */
export function MessagesWithNoChat({ inset, kind }: { inset: number; kind: "session" | "chat" }) {
  const { all, link } = useOutbox();
  const { view, rootChats } = useLive();
  const there = useMemo(
    () => (kind === "session" ? view && openSessionIds(view) : rootChats && new Set(rootChats.map((c) => c.id))),
    [kind, view, rootChats],
  );
  return (
    <>
      {withoutAPlace(all, kind, there).map((m) => {
        const line = stateLine(m, { link, agent: "the agent", forMs: Infinity });
        const shown = { ...line, actions: line.actions.filter((a) => a === "copy" || a === "delete" || a === "fine") };
        return <Shown key={m.id} m={m} sub={kind === "session" ? "For a session you can no longer open here" : "For a chat that is gone"} agent="the agent" line={shown} inset={inset} />;
      })}
    </>
  );
}
