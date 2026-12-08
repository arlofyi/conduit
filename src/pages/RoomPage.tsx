import { RootChatView } from "../components/RootChatView";

/** Route `/rooms/<chatId>`: a root chat. `RootChatView` reads the chat from the mirrored
 *  `selectedRootChatId`, which is this route's chat id. Not keyed by chat: moving between
 *  rooms keeps the view mounted, as it always has. */
export function RoomPage() {
  return <RootChatView />;
}
