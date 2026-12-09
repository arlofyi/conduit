import { GlobeIcon } from "@agents/components/RoomsIcons";
import { IconButton } from "@agents/components/ui";
import { useDock } from "@agents/features/dock/useDock";

/** Opens the browser beside this chat, or closes it. In the chat's header. */
export function BrowserButton() {
  const { docked, show, close } = useDock();
  const open = docked?.kind === "browser";

  return (
    <IconButton label={open ? "Close the browser" : "Open the browser"} onClick={() => (open ? close() : show({ kind: "browser" }))}>
      <GlobeIcon size={13} />
    </IconButton>
  );
}
