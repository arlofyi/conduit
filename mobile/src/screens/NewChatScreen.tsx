/**
 * "+" on Sessions: start a session from the phone — pick the project, pick the agent, optionally
 * give it a title and a first message (with neither, the agent starts idle and the computer names it). Sends the bridge's existing `spawn`; the Mac creates the session, opens its
 * tab and hands it the message; on `spawned` this sheet becomes that chat.
 *
 * Agents: Claude and Antigravity can be started here, because their conversations reach the
 * phone (Claude's transcript, Antigravity's conversation database). The others are listed, disabled, as
 * "Opens on your computer only". The computer budgets spawns per phone (10 an hour).
 *
 * Start is disabled while a spawn is pending, and a timed-out spawn is never retried by
 * itself: the Mac may have started it, and a second press is the reader's call.
 */
import { StackActions } from "@react-navigation/native";
import React, { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useLive, useUsagePolling } from "../bridge/LiveProvider";
import { severityColor } from "../components/UsageMeters";
import { useIsSplit } from "../components/SplitFrame";
import { openChatPane } from "../navRef";
import { accountOptions, suggestedAccount } from "../logic/accounts";
import { availabilityLine } from "../logic/usage";
import { AgentMarkGlyph } from "../components/AgentAvatar";
import { useListSelection } from "../data/ListSelection";
import { accentFor } from "../logic/accent";
import { defaultProject, profileName, projectsInProfile, selectedProfile } from "../logic/chatList";
import { AGENTS, agentInfo, chatOnPhone } from "../logic/agents";
import { glyphInk, mix } from "../logic/color";
import type { NewChatProps } from "../navigation";
import { useTheme } from "../theme/ThemeContext";
import { MIN_TOUCH, TYPE } from "../theme/type";
import { SheetScaffold } from "./Sheets";

export function NewChatScreen({ navigation }: NewChatProps) {
  const { palette: p } = useTheme();
  const { view, spawn, spawnState, resetSpawn, conn, usage } = useLive();
  useUsagePolling(true);
  const split = useIsSplit();
  const { filter, profileSel } = useListSelection();
  // The projects of the profile the Sessions list is showing: a session started here must
  // appear in the list the reader goes back to (logic/chatList.ts `selectedProfile`).
  const profileId = view ? selectedProfile(view, profileSel) : null;
  const projects = useMemo(() => (view ? projectsInProfile(view, profileId) : []), [view, profileId]);

  // The reader's pick while it is still offered; else the list's project filter, else the
  // first project. Derived, so a list that arrives (or a profile's projects that change)
  // after the sheet opened still leaves a project chosen.
  const [pickedProject, setProjectId] = useState<string | null>(null);
  const projectId = defaultProject(projects, pickedProject, filter);
  // Claude first and the only one selectable: it is the agent whose chat the phone can show.
  // The others are listed so the reader knows they exist, and start on your computer.
  const agents = useMemo(() => {
    const used = new Set(projects.flatMap((x) => x.sessions.map((s) => s.agent)));
    const rank = (id: string) => (chatOnPhone(id) ? 2 : used.has(id) ? 1 : 0);
    return [...AGENTS].sort((a, b) => rank(b.id) - rank(a.id));
  }, [projects]);
  const [agent, setAgent] = useState("claude");
  const [text, setText] = useState("");
  const [title, setTitle] = useState("");
  // The account: "" follows the project's default. Until the reader picks one, it follows the
  // suggestion, which moves off a SPENT default onto an account that can work now.
  const accountOpts = useMemo(() => accountOptions(view, projectId, agent, usage?.rows ?? null), [view, projectId, agent, usage]);
  const suggested = suggestedAccount(accountOpts);
  const [picked, setPicked] = useState<{ key: string; ref: string } | null>(null);
  const pickKey = `${projectId}|${agent}`;
  const account = picked && picked.key === pickKey && accountOpts.some((o) => o.ref === picked.ref) ? picked.ref : suggested;
  const accountOpt = accountOpts.find((o) => o.ref === account) ?? null;
  const defaultOpt = accountOpts.find((o) => o.ref === "") ?? null;

  // A previous attempt's answer must not open a chat now.
  useEffect(() => {
    resetSpawn();
  }, [resetSpawn]);

  useEffect(() => {
    if (spawnState.phase !== "spawned") return;
    const s = spawnState;
    resetSpawn();
    const params = { sessionId: s.sessionId, projectId: s.projectId, name: s.name, branch: null };
    // Split view: the new chat takes the right pane (a second chat stacked on the open one
    // would keep both attached).
    if (split) openChatPane(params, true);
    else navigation.dispatch(StackActions.replace("Chat", params));
  }, [spawnState, resetSpawn, navigation, split]);

  const pending = spawnState.phase === "pending";
  const ready = conn.phase === "ready";
  const canStart = ready && !pending && projectId !== null && chatOnPhone(agent);
  const project = projects.find((x) => x.id === projectId) ?? null;

  return (
    <SheetScaffold title="New session" onClose={() => navigation.goBack()}>
      <Label>Project</Label>
      {projects.length === 0 ? (
        <Text style={{ marginHorizontal: 20, marginBottom: 6, fontSize: TYPE.footnote, color: p.textMid }}>
          {!view
            ? ready
              ? "Waiting for your computer's projects…"
              : "Not connected to your computer."
            : view.projects.length === 0
              ? "No projects yet. Add one in Conduit on your computer."
              : `No projects in ${profileName(view, profileId)}. Pick another profile in the Sessions menu, or add a project on your computer.`}
        </Text>
      ) : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentInsetAdjustmentBehavior="never" style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 16, paddingBottom: 4 }}>
        {projects.map((x) => {
          const on = x.id === projectId;
          const c = accentFor(x);
          return (
            <Pressable
              key={x.id}
              onPress={() => setProjectId(x.id)}
              accessibilityRole="button"
              accessibilityState={{ selected: on }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 7,
                height: 34,
                paddingHorizontal: 13,
                borderRadius: 17,
                borderWidth: 1,
                borderColor: on ? mix(c, p.panelBg, 0.6) : p.border,
                backgroundColor: on ? mix(c, p.panelBg, 0.16) : "transparent",
              }}
            >
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c }} />
              <Text maxFontSizeMultiplier={1.6} style={{ fontSize: TYPE.subhead, color: on ? p.textBright : p.textMid, fontWeight: on ? "600" : "400" }}>{x.name}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      <Label>Agent</Label>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentInsetAdjustmentBehavior="never" style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 16, paddingBottom: 4 }}>
        {agents.map((a) => {
          const on = a.id === agent;
          const usable = chatOnPhone(a.id);
          const ink = glyphInk(a.tint, p.textBright, p.panelBg);
          return (
            <Pressable
              key={a.id}
              onPress={() => usable && setAgent(a.id)}
              disabled={!usable}
              accessibilityRole="button"
              accessibilityLabel={usable ? a.label : `${a.label}, opens on your computer only`}
              accessibilityState={{ selected: on, disabled: !usable }}
              style={{
                opacity: usable ? 1 : 0.5,
                width: 84,
                paddingVertical: 10,
                alignItems: "center",
                gap: 7,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: on ? mix(a.tint, p.panelBg, 0.6) : p.border,
                backgroundColor: on ? mix(a.tint, p.panelBg, 0.14) : p.sidebarBg,
              }}
            >
              <View
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 10,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: mix(a.tint, p.panelBg, 0.15),
                }}
              >
                <AgentMarkGlyph agent={a.id} size={20} color={ink} />
              </View>
              <Text maxFontSizeMultiplier={1.6} style={{ fontSize: TYPE.caption, color: on ? p.textBright : p.textMid, fontWeight: on ? "600" : "400" }} numberOfLines={1}>
                {a.label.replace(/ (CLI|Code|Agent)$/, "")}
              </Text>
              {usable ? null : (
                <Text maxFontSizeMultiplier={1.4} style={{ fontSize: 10, color: p.textDim, textAlign: "center", marginTop: -3 }} numberOfLines={2}>
                  Opens on your computer only
                </Text>
              )}
            </Pressable>
          );
        })}
      </ScrollView>

      {accountOpts.length > 0 ? (
        <>
          <Label>Account</Label>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentInsetAdjustmentBehavior="never" style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 16, paddingBottom: 4 }}>
            {accountOpts.map((o) => {
              const on = o.ref === account;
              const st = o.availability.state;
              const dot = st === "blocked" ? p.red : st === "low" ? p.amber : st === "ok" ? p.green : p.textDim;
              return (
                <Pressable
                  key={o.ref || "default"}
                  onPress={() => setPicked({ key: pickKey, ref: o.ref })}
                  accessibilityRole="button"
                  accessibilityLabel={`${o.label}, ${availabilityLine(o.availability, Date.now())}`}
                  accessibilityState={{ selected: on }}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 7,
                    height: 34,
                    paddingHorizontal: 13,
                    borderRadius: 17,
                    borderWidth: 1,
                    borderColor: on ? mix(p.accent, p.panelBg, 0.6) : p.border,
                    backgroundColor: on ? mix(p.accent, p.panelBg, 0.16) : "transparent",
                    opacity: st === "blocked" && !on ? 0.6 : 1,
                  }}
                >
                  <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dot }} />
                  <Text maxFontSizeMultiplier={1.6} style={{ fontSize: TYPE.subhead, color: on ? p.textBright : p.textMid, fontWeight: on ? "600" : "400" }}>
                    {o.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
          {accountOpt ? (
            <Text
              style={{
                marginHorizontal: 20,
                marginBottom: 6,
                fontSize: TYPE.footnote,
                color: accountOpt.availability.state === "blocked" ? p.red : accountOpt.availability.state === "low" ? severityColor(p, "warn") : p.textMid,
              }}
            >
              {account !== "" && account === suggested && defaultOpt?.availability.state === "blocked"
                ? `The default account is out of usage (${availabilityLine(defaultOpt.availability, Date.now())}), so this starts on ${accountOpt.label}.`
                : availabilityLine(accountOpt.availability, Date.now())}
            </Text>
          ) : null}
        </>
      ) : null}

      <Label>Title (optional)</Label>
      <View style={{ marginHorizontal: 16, marginBottom: 6 }}>
        <TextInput
          value={title}
          onChangeText={setTitle}
          maxLength={40}
          placeholder="Named from the first message if left blank"
          placeholderTextColor={p.textMid}
          accessibilityLabel="Title"
          selectionColor={p.accent}
          keyboardAppearance={p.appearance}
          returnKeyType="next"
          style={{
            height: 44,
            borderRadius: 12,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: p.border,
            backgroundColor: p.sidebarBg,
            paddingHorizontal: 14,
            color: p.textBright,
            fontSize: TYPE.callout,
          }}
        />
      </View>

      <Label>First message (optional)</Label>
      <View style={{ marginHorizontal: 16 }}>
        <TextInput
          value={text}
          onChangeText={setText}
          multiline
          placeholder={`What should ${agentInfo(agent).label} do${project ? ` in ${project.name}` : ""}?`}
          placeholderTextColor={p.textMid}
          accessibilityLabel="First message"
          selectionColor={p.accent}
          keyboardAppearance={p.appearance}
          style={{
            minHeight: 92,
            maxHeight: 180,
            borderRadius: 14,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: p.border,
            backgroundColor: p.sidebarBg,
            paddingHorizontal: 14,
            paddingTop: 11,
            paddingBottom: 11,
            color: p.textBright,
            fontSize: TYPE.callout,
            lineHeight: 21,
            textAlignVertical: "top",
          }}
        />
        {spawnState.phase === "failed" ? (
          <Text style={{ marginTop: 8, fontSize: TYPE.footnote, color: p.red }}>{spawnState.message}</Text>
        ) : null}
        <Pressable
          onPress={() => projectId && spawn(projectId, text, agent, title, account)}
          disabled={!canStart}
          accessibilityRole="button"
          accessibilityLabel="Start session"
          accessibilityState={{ disabled: !canStart, busy: pending }}
          style={({ pressed }) => ({
            marginTop: 14,
            height: MIN_TOUCH + 4,
            borderRadius: (MIN_TOUCH + 4) / 2,
            alignItems: "center",
            justifyContent: "center",
            flexDirection: "row",
            gap: 8,
            backgroundColor: canStart ? p.accent : p.selectionBg,
            transform: [{ scale: pressed ? 0.98 : 1 }],
          })}
        >
          {pending ? <ActivityIndicator color={p.meText} /> : null}
          <Text style={{ fontSize: TYPE.body, fontWeight: "600", color: canStart || pending ? p.meText : p.textDim }}>
            {pending ? "Starting…" : "Start session"}
          </Text>
        </Pressable>
      </View>
    </SheetScaffold>
  );
}

function Label({ children }: { children: string }) {
  const { palette: p } = useTheme();
  return <Text style={{ marginHorizontal: 20, marginTop: 6, marginBottom: 8, fontSize: TYPE.footnote, color: p.textMid }}>{children}</Text>;
}
