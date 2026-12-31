/** New sessions he asked for that the computer has not started yet, above the list of the ones
 * it has. Each says how far it got and what he can do, like any other message. */
import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { useLive } from "../bridge/LiveProvider";
import { useOutbox } from "../bridge/OutboxProvider";
import { agentInfo } from "../logic/agents";
import { newSessionTitle, stateLine, type OutMsg } from "../logic/outbox";
import { useTheme } from "../theme/ThemeContext";
import { TYPE } from "../theme/type";
import { MessageState } from "./MessageState";

export function WaitingSessions({ inset, onEdit }: { inset: number; /** its words are going back into the form */ onEdit: (m: OutMsg) => void }) {
  const { palette: p } = useTheme();
  const { all, act, link } = useOutbox();
  const { view } = useLive();
  const rows = all.filter((m) => m.target.t === "new" && !m.sessionId);
  if (rows.length === 0) return null;
  return (
    <View>
      {rows.map((m) => {
        if (m.target.t !== "new") return null;
        const { projectId, agent } = m.target;
        const name = agentInfo(agent).label;
        const line = stateLine(m, { link, agent: name, forMs: Infinity });
        const project = view?.projects.find((x) => x.id === projectId)?.name ?? "A project that is gone";
        return (
          <View key={m.id} style={{ paddingHorizontal: inset, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: p.border }}>
            <Text style={{ fontSize: TYPE.body, fontWeight: "600", color: p.textBright }} numberOfLines={1}>
              {newSessionTitle(m)}
            </Text>
            <Text style={{ fontSize: TYPE.subhead, color: p.textMid }} numberOfLines={1}>
              {`${project} · ${name} · ${line.problem ? "Not started" : "Waiting to start"}`}
            </Text>
            <MessageState
              m={m}
              line={line}
              left
              info={{
                link,
                agent: name,
                onCopied: () => undefined,
                onAct: (id, a) => {
                  if (act(id, a) && a === "edit") onEdit(m);
                },
              }}
            />
          </View>
        );
      })}
    </View>
  );
}
