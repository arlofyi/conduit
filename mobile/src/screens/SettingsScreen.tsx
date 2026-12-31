import React from "react";
import { Alert, Platform, ScrollView, Switch, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useIsFocused } from "@react-navigation/native";
import { useLive, useUsagePolling } from "../bridge/LiveProvider";
import { Card, Row, SectionLabel } from "../components/form";
import { UsageSection } from "../components/UsageSection";
import { StorageCard } from "../components/StorageCard";
import { UpdateCard } from "../components/UpdateCard";
import { DiagnosticsCard } from "../components/DiagnosticsCard";
import { usePrefs } from "../data/PrefsProvider";
import { useBgWatch } from "../data/BgWatchProvider";
import { alertProblem } from "../logic/alertHealth";
import { anyNotify } from "../logic/watch";
import type { Prefs } from "../data/prefs";
import { connStatus, forgetConfirm } from "../logic/connCopy";
import { isLoopbackMac } from "../logic/macs";
import type { SettingsProps } from "../navigation";
import { useTheme } from "../theme/ThemeContext";
import { TYPE, tabBarClearance } from "../theme/type";

/** `ws://host:port` → `host:port` */
const hostPort = (url: string) => url.replace(/^wss?:\/\//, "");

export function SettingsScreen({ navigation }: SettingsProps) {
  const { palette: p, cycle } = useTheme();
  const insets = useSafeAreaInsets();
  const { currentMac, conn, address, hello, forget, usage } = useLive();
  // Usage first: polled while this tab is showing (at most once a minute).
  useUsagePolling(useIsFocused());
  const { prefs, setPrefs } = usePrefs();
  // Android: these switches also reach the lock screen (modules/bg-watch).
  const bg = useBgWatch();
  const notifyKeys: (keyof Prefs)[] = [
    "notifyQuestion",
    "notifyPermission",
    "notifyFinished",
    "notifyFailed",
    "notifyStopped",
    "notifyUnreachable",
  ];

  /** what keeps an allowed alert quiet on this phone (silent mode, a muted channel), if anything */
  const problem = bg.notificationsAllowed && anyNotify(prefs) ? alertProblem(bg.alertHealth) : null;

  const macName = hello?.macName ?? currentMac?.macName ?? "—";
  const status = connStatus(conn, macName);
  const route = !currentMac
    ? "—"
    : isLoopbackMac(currentMac)
      ? "This computer (simulator)"
      : `Tailscale · ${currentMac.dnsName || currentMac.ip}`;

  const confirmForget = () => {
    if (!currentMac) return;
    const c = forgetConfirm(currentMac.macName);
    Alert.alert(c.title, c.body, [
      { text: "Cancel", style: "cancel" },
      { text: "Forget", style: "destructive", onPress: () => forget() },
    ]);
  };

  const toggle = (key: keyof Omit<Prefs, "theme" | "splitListWidth" | "codeTextScale" | "docTextScale" | "alertsVersion">, title: string, first?: boolean, subtitle?: string) => (
    <Row
      first={first}
      title={title}
      subtitle={subtitle}
      accessibilityLabel={title}
      right={
        <Switch
          value={prefs[key]}
          onValueChange={(v) => {
            setPrefs({ [key]: v });
            // turning one on is when notifications are worth asking for
            if (v && bg.available && notifyKeys.includes(key) && !bg.notificationsAllowed) bg.requestNotifications().catch(() => {});
          }}
          trackColor={{ true: p.accent, false: p.selectionBg }}
          accessibilityLabel={title}
        />
      }
    />
  );

  return (
    <View style={{ flex: 1, backgroundColor: p.panelBg }}>
      <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 20, paddingBottom: 4 }}>
        <Text style={{ fontSize: TYPE.title, fontWeight: "700", color: p.textBright }}>Settings</Text>
      </View>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: tabBarClearance(32, insets.bottom, Platform.OS) }}>
        <SectionLabel>Usage</SectionLabel>
        <UsageSection usage={usage} connected={conn.phase === "ready"} />

        <SectionLabel>Notify me when</SectionLabel>
        <Card>
          {toggle("notifyQuestion", "A session asks a question", true)}
          {toggle("notifyPermission", "A permission is needed")}
          {toggle("notifyFinished", "A session finishes", false, "Its turn is over and nothing it started is still running")}
          {toggle("notifyFailed", "A turn fails", false, "It ended on an error: a rate limit, sign-in or API problem")}
          {toggle("notifyStopped", "A running session is stopped", false, "From your computer, this phone, or the idle auto-stop")}
          {bg.available &&
            toggle(
              "notifyUnreachable",
              "Your computer is out of reach",
              false,
              "With the screen off, for 10 minutes, while Tailscale is on. Never when you turn Tailscale off.",
            )}
          {bg.available && anyNotify(prefs) && !bg.notificationsAllowed && (
            <Row
              title="Notifications are off for Conduit"
              subtitle="You'll only see these while the app is open. Turn them on to get them on your lock screen."
              value="Turn on"
              tone="accent"
              onPress={() => {
                bg.requestNotifications().catch(() => {});
              }}
            />
          )}
          {problem && (
            <Row
              title={problem.title}
              subtitle={problem.subtitle}
              value={problem.kind ? "Open" : undefined}
              tone={problem.kind ? "accent" : undefined}
              onPress={problem.kind ? () => bg.openAlertSettings(problem.kind!) : undefined}
            />
          )}
          {bg.alertHealth && bg.notificationsAllowed && (
            <Row
              title="Send a test alert"
              subtitle="Sounds and vibrates like an agent asking for you"
              tone="accent"
              onPress={() => {
                if (!bg.testAlert()) Alert.alert("No alert was sent", "Notifications are off for Conduit on this phone.");
              }}
            />
          )}
          {bg.available && anyNotify(prefs) && bg.stoppedByUser && (
            <Row
              title="Stopped from the notification"
              subtitle="Nothing reaches you while the screen is off until you turn this back on (or change a switch above)."
              value="Turn on"
              tone="accent"
              onPress={bg.resumeWatching}
            />
          )}
          {bg.available && anyNotify(prefs) && bg.notificationsAllowed && bg.batteryRestricted && !prefs.batteryHintDismissed && (
            <>
              <Row
                title="Let Conduit run in the background"
                subtitle="Your phone may stop Conduit while the screen is off, and then nothing reaches you. Allow background activity under Battery."
                value="Open"
                tone="accent"
                onPress={bg.openBatterySettings}
              />
              <Row title="Not now" tone="dim" onPress={() => setPrefs({ batteryHintDismissed: true })} />
            </>
          )}
        </Card>

        <SectionLabel>Appearance</SectionLabel>
        <Card>
          <Row first title="Theme" value={p.label} onPress={cycle} accessibilityLabel={`Theme, ${p.label}. Tap to change.`} />
          {toggle(
            "splitView",
            "Side-by-side on wide screens",
            false,
            "On a tablet, in landscape or in a wide split-screen window, the list stays beside the open chat. Drag the divider to resize it.",
          )}
        </Card>

        <UpdateCard />

        <StorageCard />

        <SectionLabel>Connection</SectionLabel>
        <Card>
          <Row first title="Computer" value={macName} />
          <Row title="Address" value={address ? hostPort(address) : "—"} />
          <Row title="Route" value={route} />
          <Row
            title="Status"
            right={
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 1 }}>
                <View
                  style={{
                    width: 7,
                    height: 7,
                    borderRadius: 4,
                    backgroundColor: status.tone === "ok" ? p.green : status.tone === "busy" ? p.amber : p.red,
                  }}
                />
                <Text style={{ color: p.textMid, fontSize: TYPE.subhead, flexShrink: 1 }} numberOfLines={2}>
                  {status.tone === "ok" ? "Connected" : status.text}
                </Text>
              </View>
            }
          />
          <Row title="Switch computer…" tone="accent" onPress={() => navigation.navigate("Connect")} />
          <Row title="Forget this computer" tone="danger" onPress={confirmForget} disabled={!currentMac} />
        </Card>

        <DiagnosticsCard />
      </ScrollView>
    </View>
  );
}
