import React, { useEffect, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useLive } from "../bridge/LiveProvider";
import { sudoHint, sudoTitle } from "../logic/sudo";
import { useTheme } from "../theme/ThemeContext";
import { TYPE } from "../theme/type";

/**
 * A Linux computer's "sudo for sessions" request (logic/sudo.ts), over whatever screen is up:
 * a session is blocked on it, so it is not tucked into one chat.
 *
 * The password lives in this component's input only. It is sent once (`sudounlock`), the
 * field is cleared at the same moment, and it is never stored, cached or logged.
 */
export function SudoPrompt() {
  const { sudo, sudoAnswer, view } = useLive();
  const { palette: p } = useTheme();
  const [password, setPassword] = useState("");
  const item = sudo.items[0];
  const id = item?.id ?? null;

  // A different request (or none): never carry a typed password over to it.
  useEffect(() => setPassword(""), [id]);

  if (!item) return null;
  const sending = !!sudo.sending[item.id];
  const error = sudo.errors[item.id];
  const sessionName =
    view?.projects.flatMap((pr) => pr.sessions).find((s) => s.id === item.sessionId)?.name ?? "A session";

  const send = (allow: boolean) => {
    if (sending) return;
    if (allow && item.needsPassword && password.length === 0) return;
    const pw = allow && item.needsPassword ? password : undefined;
    setPassword("");
    sudoAnswer(item.id, allow, pw);
  };

  const btn = (fill: string) => ({
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: fill,
    opacity: sending ? 0.5 : 1,
  });

  return (
    <Modal transparent animationType="fade" visible onRequestClose={() => send(false)}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={{ flex: 1, justifyContent: "center", padding: 16, backgroundColor: "rgba(0,0,0,0.55)" }}
      >
        <View
          accessibilityRole="alert"
          style={{
            backgroundColor: p.sidebarBg,
            borderRadius: 16,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: p.amber,
            padding: 16,
            gap: 10,
          }}
        >
          <Text style={{ fontSize: TYPE.headline, fontWeight: "700", color: p.textBright }}>{sudoTitle(item)}</Text>
          <Text style={{ fontSize: TYPE.footnote, color: p.textMid }}>
            {sessionName} wants to run <Text style={{ color: p.textBright, fontWeight: "600" }}>{item.command || "a command"}</Text> as
            root.
          </Text>
          {item.needsPassword && (
            <TextInput
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              importantForAutofill="no"
              textContentType="none"
              contextMenuHidden
              editable={!sending}
              autoFocus
              placeholder="Your computer password"
              placeholderTextColor={p.textDim}
              accessibilityLabel="Your computer password for sudo"
              returnKeyType="go"
              onSubmitEditing={() => send(true)}
              style={{
                fontSize: TYPE.body,
                color: p.textBright,
                backgroundColor: p.panelBg,
                borderRadius: 10,
                borderWidth: StyleSheet.hairlineWidth,
                borderColor: p.border,
                paddingHorizontal: 12,
                paddingVertical: 10,
              }}
            />
          )}
          {error && (
            <Text accessibilityLiveRegion="polite" style={{ fontSize: TYPE.footnote, color: p.red }}>
              {error}
            </Text>
          )}
          <Text style={{ fontSize: TYPE.caption, color: p.textDim }}>{sudoHint(item)}</Text>
          <View style={{ flexDirection: "row", justifyContent: "flex-end", alignItems: "center", gap: 10 }}>
            {sending && <ActivityIndicator color={p.textMid} />}
            {sudo.items.length > 1 && (
              <Text style={{ fontSize: TYPE.caption, color: p.textDim, flex: 1 }}>+{sudo.items.length - 1} more waiting</Text>
            )}
            <Pressable accessibilityRole="button" disabled={sending} onPress={() => send(false)} style={btn(p.chipBg)}>
              <Text style={{ color: p.chipText, fontWeight: "600" }}>Deny</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={sending || (item.needsPassword && password.length === 0)}
              onPress={() => send(true)}
              style={btn(p.accent)}
            >
              <Text style={{ color: p.meText, fontWeight: "700" }}>{item.needsPassword ? "Unlock" : "Allow"}</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
