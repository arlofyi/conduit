/**
 * A picture you can pinch, pan and double-tap: the file viewer's images and the full-screen
 * viewer. gesture-handler drives plain RN Animated values (`runOnJS`, no reanimated in this
 * app); the picture is drawn once at "contain" size and only transformed, so zooming never
 * re-decodes it.
 */
import React, { useMemo, useRef, useState } from "react";
import { Animated, Image, View, type LayoutChangeEvent } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { clampPan, MAX_ZOOM, pinchAround } from "../logic/zoom";

export function ZoomableImage({ uri, label, onSingleTap }: { uri: string; label: string; onSingleTap?: () => void }) {
  const [box, setBox] = useState({ w: 0, h: 0 });
  const scale = useRef(new Animated.Value(1)).current;
  const tx = useRef(new Animated.Value(0)).current;
  const ty = useRef(new Animated.Value(0)).current;
  /** the transform as numbers (Animated values are write-only from here) */
  const cur = useRef({ s: 1, x: 0, y: 0 });
  const start = useRef({ s: 1, x: 0, y: 0 });

  const apply = (v: { s: number; x: number; y: number }, animate = false) => {
    cur.current = v;
    if (animate) {
      Animated.parallel([
        Animated.spring(scale, { toValue: v.s, useNativeDriver: true, bounciness: 0 }),
        Animated.spring(tx, { toValue: v.x, useNativeDriver: true, bounciness: 0 }),
        Animated.spring(ty, { toValue: v.y, useNativeDriver: true, bounciness: 0 }),
      ]).start();
    } else {
      scale.setValue(v.s);
      tx.setValue(v.x);
      ty.setValue(v.y);
    }
  };
  const settle = () => apply(clampPan(cur.current, box), true);

  const gesture = useMemo(() => {
    const pinch = Gesture.Pinch()
      .runOnJS(true)
      .onStart(() => {
        start.current = cur.current;
      })
      .onUpdate((e) => apply(pinchAround(start.current, e.scale, e.focalX - box.w / 2, e.focalY - box.h / 2)))
      .onEnd(settle);
    const pan = Gesture.Pan()
      .runOnJS(true)
      .averageTouches(true)
      .onStart(() => {
        start.current = cur.current;
      })
      .onUpdate((e) => {
        // At 1x there is nothing to pan to; let the screen's own gestures have the touch.
        if (cur.current.s <= 1.01 && start.current.s <= 1.01) return;
        apply({ ...cur.current, x: start.current.x + e.translationX, y: start.current.y + e.translationY });
      })
      .onEnd(settle);
    const doubleTap = Gesture.Tap()
      .runOnJS(true)
      .numberOfTaps(2)
      .onEnd((e) => {
        if (cur.current.s > 1.05) apply({ s: 1, x: 0, y: 0 }, true);
        else apply(clampPan(pinchAround({ s: 1, x: 0, y: 0 }, 2.5, e.x - box.w / 2, e.y - box.h / 2), box), true);
      });
    const singleTap = Gesture.Tap()
      .runOnJS(true)
      .onEnd(() => onSingleTap?.());
    return Gesture.Exclusive(doubleTap, Gesture.Simultaneous(pinch, pan, singleTap));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box.w, box.h, onSingleTap]);

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={{ flex: 1, overflow: "hidden" }}
        onLayout={(e: LayoutChangeEvent) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
        accessible
        accessibilityRole="image"
        accessibilityLabel={label}
        accessibilityHint={`Pinch or double-tap to zoom, up to ${MAX_ZOOM} times`}
      >
        <Animated.View style={{ flex: 1, transform: [{ translateX: tx }, { translateY: ty }, { scale }] }}>
          <Image source={{ uri }} resizeMode="contain" style={{ width: "100%", height: "100%" }} />
        </Animated.View>
      </View>
    </GestureDetector>
  );
}
