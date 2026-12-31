/**
 * SF Symbol -> Material Symbol, for Android.
 *
 * expo-symbols draws SF Symbols on iOS only. Given a bare SF name on Android it renders its
 * `fallback`, which is nothing, so every icon in the app was blank there. Each SF name the
 * app uses maps to the Material Symbol that expo-symbols draws from its bundled font.
 * Where Android has its own convention the Android idiom wins (a back ARROW, a vertical
 * overflow menu) rather than a literal look-alike.
 *
 * `AppSymbol` is the ONLY type `Icon`/`GlassCircle`/`SheetRow` accept, so an icon with no
 * Android mapping fails `tsc` instead of rendering blank on Android. `satisfies` checks
 * that every key is a real SF Symbol and every value a real Material Symbol;
 * `androidSymbols.test.ts` checks the values against the font expo-symbols actually ships.
 */
import type { AndroidSymbol, SFSymbol } from "expo-symbols";

export const ANDROID_SYMBOLS = {
  "arrow.clockwise": "refresh",
  "arrow.down.right.and.arrow.up.left": "close_fullscreen",
  "arrow.triangle.branch": "fork_right",
  "arrow.up.right.square": "open_in_new",
  "bubble.left.and.bubble.right": "forum",
  camera: "photo_camera",
  checkmark: "check",
  "checkmark.circle.fill": "check_circle",
  "checkmark.square.fill": "check_box",
  "chevron.down": "expand_more",
  "chevron.left": "arrow_back",
  "chevron.right": "chevron_right",
  "chevron.up": "expand_less",
  checklist: "checklist",
  circle: "radio_button_unchecked",
  "circle.dotted": "pending",
  "circle.lefthalf.filled": "contrast",
  cpu: "memory",
  doc: "description",
  "doc.text": "article",
  "doc.on.doc": "content_copy",
  ellipsis: "more_vert",
  eraser: "ink_eraser",
  folder: "folder",
  "gauge.with.dots.needle.33percent": "speed",
  gearshape: "settings",
  globe: "public",
  "info.circle": "info",
  link: "link",
  "list.number": "format_list_numbered",
  laptopcomputer: "computer",
  lock: "lock",
  "lock.fill": "lock",
  "exclamationmark.triangle.fill": "warning",
  "arrow.down.circle": "download",
  "sidebar.left": "view_sidebar",
  "paperplane.fill": "send",
  pencil: "edit",
  "person.crop.circle": "account_circle",
  paperclip: "attach_file",
  photo: "image",
  "photo.on.rectangle": "photo_library",
  plus: "add",
  "slider.horizontal.3": "tune",
  sparkles: "auto_awesome",
  square: "check_box_outline_blank",
  "square.and.arrow.down": "download",
  "square.and.arrow.up": "share",
  "square.stack": "stacks",
  "stop.circle": "stop_circle",
  "stop.fill": "stop",
  "text.alignleft": "wrap_text",
  trash: "delete",
  "wifi.slash": "wifi_off",
  xmark: "close",
  "xmark.circle.fill": "cancel",
  bolt: "bolt",
  magnifyingglass: "search",
  pin: "push_pin",
  power: "power_settings_new",
  "play.circle": "play_circle",
  "server.rack": "dns",
  terminal: "terminal",
  "text.cursor": "text_select_start",
  "textformat.size.smaller": "text_decrease",
  "textformat.size.larger": "text_increase",
  "arrow.up.left.and.arrow.down.right": "fit_screen",
  // how far a message got (logic/outbox.ts stateLine): one shape each
  clock: "schedule",
  "arrow.up": "arrow_upward",
  pause: "pause",
  keyboard: "keyboard",
  "checkmark.circle": "done_all",
  questionmark: "question_mark",
  exclamationmark: "priority_high",
  paperplane: "outgoing_mail",
} as const satisfies Partial<Record<SFSymbol, AndroidSymbol>>;

/** Every symbol the app draws: an SF Symbol name that has an Android equivalent. */
export type AppSymbol = keyof typeof ANDROID_SYMBOLS;

export function androidSymbolFor(sf: AppSymbol): AndroidSymbol {
  return ANDROID_SYMBOLS[sf];
}
