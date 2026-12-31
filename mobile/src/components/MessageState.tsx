/**
 * How far one of his messages got (logic/outbox.ts `stateLine`): a small icon beside the time,
 * and, once a state has lasted, the words under the message with what he can do about it.
 */
import * as Clipboard from "expo-clipboard";
import React, { useEffect, useState } from "react";
import { Alert, Pressable, Text, View } from "react-native";
import { actLabel, stateLine, type ChatMark, type OutMsg, type StateAct, type StateLine } from "../logic/outbox";
import type { OutAct, OutLink } from "../logic/outboxSync";
import { useTheme } from "../theme/ThemeContext";
import { TYPE } from "../theme/type";
import { Icon } from "./Glass";

/** Everything a bubble needs to show and act on the state of a message still in the outbox. */
export interface OutInfo {
  link: OutLink;
  /** the agent's name, for the words */
  agent: string;
  onAct: (id: string, act: OutAct) => void;
  onCopied: () => void;
}

const LASTED_MS = 2_000;
const BUTTON = 48;

/** The state's line; its words come once one state has lasted, and then stay, so the chat
 * moves at most once per message. */
export function useStateLine(m: OutMsg | undefined, info: OutInfo | undefined): StateLine | null {
  const [lasted, setLasted] = useState(() => !!m && Date.now() - m.sentAt >= LASTED_MS);
  const state = m ? `${m.state}|${m.reason ?? ""}` : null;
  useEffect(() => {
    if (state === null || lasted) return;
    const t = setTimeout(() => setLasted(true), LASTED_MS);
    return () => clearTimeout(t);
  }, [state, lasted]);
  if (!m || !info) return null;
  return stateLine(m, { link: info.link, agent: info.agent, forMs: lasted ? LASTED_MS : 0 });
}

export function StateIcon({ m, line, color }: { m: OutMsg; line: StateLine; color: string }) {
  const { palette: p } = useTheme();
  return <Icon name={line.icon} size={13} color={m.state === "failed" ? p.red : m.state === "unsure" ? p.amber : color} />;
}

/** In a list: this chat still has a message of his to send, or to decide about. */
export function ChatMarkIcon({ kind }: { kind: ChatMark["kind"] }) {
  const { palette: p } = useTheme();
  const bad = kind === "problem";
  return <Icon name={bad ? "exclamationmark" : "clock"} size={15} color={bad ? p.red : p.textMid} />;
}

export function MessageState({ m, line, info, left = false }: { m: OutMsg; line: StateLine; info: OutInfo; /** in a list, not under a bubble */ left?: boolean }) {
  const side = left ? "flex-start" : "flex-end";
  const { palette: p } = useTheme();
  const [open, setOpen] = useState(false);
  if (!line.words) return null;
  const more = !line.problem && line.actions.length > 0;
  const press = (act: StateAct) => {
    if (act === "copy") {
      Clipboard.setStringAsync(m.text).then(info.onCopied).catch(() => undefined);
      return;
    }
    if (act !== "delete") {
      info.onAct(m.id, act);
      return;
    }
    Alert.alert("Delete this message?", m.state === "unconfirmed" ? "It goes from this phone only." : "The agent has not had it, and there is no other copy.", [
      { text: "Keep", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => info.onAct(m.id, "delete") },
    ]);
  };
  return (
    <View style={{ alignItems: side, marginTop: 3 }}>
      <Pressable
        onPress={() => setOpen((o) => !o)}
        disabled={!more}
        accessibilityRole={more ? "button" : "text"}
        accessibilityState={more ? { expanded: open } : undefined}
        accessibilityLabel={more ? `${line.words}. Options` : line.words}
        hitSlop={{ top: 6, bottom: 14, left: 14, right: 10 }}
      >
        <Text
          accessibilityLiveRegion="polite"
          style={{ textAlign: left ? "left" : "right", fontSize: TYPE.footnote, lineHeight: 18, color: m.state === "failed" ? p.red : p.textMid }}
        >
          {line.words}
          {more ? <Text style={{ color: p.accent, fontWeight: "600" }}>{open ? "  Close" : "  Options"}</Text> : null}
        </Text>
      </Pressable>
      {line.problem || (more && open) ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: side, gap: 8, marginTop: 6 }}>
          {line.actions.map((act) => (
            <Pressable
              key={act}
              onPress={() => press(act)}
              accessibilityRole="button"
              style={({ pressed }) => ({
                minHeight: BUTTON,
                minWidth: BUTTON,
                paddingHorizontal: 14,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: p.border,
                backgroundColor: pressed ? p.selectionBg : p.sidebarBg,
                alignItems: "center",
                justifyContent: "center",
              })}
            >
              <Text style={{ fontSize: TYPE.subhead, fontWeight: "600", color: act === "delete" ? p.red : p.textBright }}>{actLabel(act, m.state)}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}
