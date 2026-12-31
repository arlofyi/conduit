/**
 * Messages that may not have reached a computer this phone is no longer paired with. They
 * cannot be sent any more (pairing again makes this a new phone to that computer), but the
 * words are his: each can be copied, and they go only when he deletes them.
 */
import * as Clipboard from "expo-clipboard";
import React, { useCallback, useEffect, useState } from "react";
import { Alert, Pressable, Text } from "react-native";
import { useLive } from "../bridge/LiveProvider";
import { outboxStore } from "../data/outboxFs";
import { bubbleText, type OutMsg } from "../logic/outbox";
import { useTheme } from "../theme/ThemeContext";
import { MIN_TOUCH, TYPE } from "../theme/type";
import { Card, Para, Row, SectionLabel } from "./form";

/** Forget a computer, after saying what goes with it. */
export async function askForget(ask: (waiting: number) => { title: string; body: string }, deviceId: string, forget: () => void): Promise<void> {
  const c = ask(await outboxStore.unsent(deviceId));
  Alert.alert(c.title, c.body, [
    { text: "Cancel", style: "cancel" },
    { text: "Forget", style: "destructive", onPress: forget },
  ]);
}

export function UnsentCard() {
  const { palette: p } = useTheme();
  const { macs, loaded } = useLive();
  const [left, setLeft] = useState<{ dir: string; messages: OutMsg[] }[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  const read = useCallback(() => {
    void outboxStore.left(macs.map((m) => m.deviceId)).then(setLeft);
  }, [macs]);
  useEffect(() => {
    if (loaded) read();
  }, [loaded, read]);

  const messages = left.flatMap((l) => l.messages);
  if (messages.length === 0) return null;
  const deleteAll = () =>
    Alert.alert("Delete these messages?", "They may never have arrived, and this phone may have the only copy.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => {
          outboxStore.dropLeft(left.map((l) => l.dir));
          read();
        },
      },
    ]);
  const action = (label: string, onPress: () => void, color: string, a11y: string) => (
    <Pressable
      onPress={onPress}
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      style={({ pressed }) => ({ minHeight: MIN_TOUCH, paddingHorizontal: 8, justifyContent: "center", opacity: pressed ? 0.6 : 1 })}
    >
      <Text style={{ color, fontSize: TYPE.footnote, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
  return (
    <>
      <SectionLabel>Not sent</SectionLabel>
      <Para style={{ marginBottom: 8 }}>These were for a computer this phone is no longer paired with, and may not have reached it.</Para>
      <Card>
        {messages.map((m, i) => (
          <Row
            key={m.id}
            first={i === 0}
            title={bubbleText(m)}
            subtitle={new Date(m.sentAt).toLocaleString()}
            right={action(
              copied === m.id ? "Copied" : "Copy",
              () => void Clipboard.setStringAsync(m.text).then(() => setCopied(m.id)).catch(() => undefined),
              p.accent,
              "Copy this message",
            )}
          />
        ))}
      </Card>
      {action("Delete all", deleteAll, p.red, "Delete all messages that were not sent")}
    </>
  );
}
