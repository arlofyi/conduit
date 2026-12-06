/**
 * A picture full screen: a file's image, a picture inside a Markdown file, or a diagram
 * drawn as PNG. Pinch, pan and double-tap to zoom; tap to hide the bars; save or share.
 */
import React, { useState } from "react";
import { Platform, StatusBar, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GlassCircle } from "../components/Glass";
import { ZoomableImage } from "../components/ZoomableImage";
import { saveImage, shareImage } from "../data/imageActions";
import { baseName } from "../logic/files";
import type { ImageViewProps } from "../navigation";
import { TYPE } from "../theme/type";

export function ImageViewScreen({ route, navigation }: ImageViewProps) {
  const { uri, name } = route.params;
  const mime = route.params.mime ?? "image/png";
  const insets = useSafeAreaInsets();
  const [chrome, setChrome] = useState(true);
  const title = baseName(name) || name;
  return (
    <View style={{ flex: 1, backgroundColor: "#000" }}>
      <StatusBar hidden={!chrome} barStyle="light-content" />
      <ZoomableImage uri={uri} label={title} onSingleTap={() => setChrome((c) => !c)} />
      {chrome ? (
        <View
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            right: 0,
            paddingTop: insets.top + 4,
            paddingBottom: 8,
            paddingHorizontal: 10,
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            backgroundColor: "rgba(0,0,0,0.55)",
          }}
        >
          <GlassCircle symbol="xmark" label="Close" onPress={() => navigation.goBack()} size={38} symbolSize={16} />
          <Text numberOfLines={1} style={{ flex: 1, color: "#fff", fontSize: TYPE.subhead, fontWeight: "600" }}>
            {title}
          </Text>
          {Platform.OS === "android" ? (
            <GlassCircle symbol="square.and.arrow.down" label="Save to a folder" onPress={() => void saveImage(uri, title, mime)} size={38} symbolSize={16} />
          ) : null}
          <GlassCircle
            symbol="square.and.arrow.up"
            label={Platform.OS === "ios" ? "Save to Photos or share" : "Share"}
            onPress={() => void shareImage(uri, title, mime)}
            size={38}
            symbolSize={16}
          />
        </View>
      ) : null}
    </View>
  );
}
