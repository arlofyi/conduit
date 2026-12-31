/** "Approval needed · Bash · Show", above the message box while the card itself is off the
 * screen (logic/approvalBar.ts). A tap brings the card into view and does nothing else. */
import React, { useEffect, useState } from "react";
import { Pressable, Text } from "react-native";
import { mix } from "../logic/color";
import { useTheme } from "../theme/ThemeContext";
import { TYPE } from "../theme/type";
import { Icon } from "./Glass";

/** The list reports what is on screen a moment after it draws it: no flash for a card that is there. */
const SETTLE_MS = 400;

export function ApprovalBar({ text, onShow }: { text: string | null; onShow: () => void }) {
  const { palette: p } = useTheme();
  const [due, setDue] = useState(false);
  const wanted = text !== null;
  useEffect(() => {
    if (!wanted) {
      setDue(false);
      return;
    }
    const t = setTimeout(() => setDue(true), SETTLE_MS);
    return () => clearTimeout(t);
  }, [wanted]);
  if (!due || text === null) return null;
  return (
    <Pressable
      onPress={onShow}
      accessibilityRole="button"
      accessibilityLabel={`${text}. Show`}
      accessibilityLiveRegion="polite"
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        minHeight: 48,
        marginHorizontal: 10,
        marginTop: 8,
        paddingHorizontal: 14,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: mix(p.amber, p.panelBg, 0.6),
        backgroundColor: mix(p.amber, p.panelBg, pressed ? 0.3 : 0.18),
      })}
    >
      <Icon name="exclamationmark.triangle.fill" size={16} color={p.amber} />
      <Text numberOfLines={1} style={{ flex: 1, color: p.textBright, fontSize: TYPE.subhead, fontWeight: "600" }}>
        {text}
      </Text>
      <Text style={{ color: p.accent, fontSize: TYPE.subhead, fontWeight: "700" }}>Show</Text>
    </Pressable>
  );
}
