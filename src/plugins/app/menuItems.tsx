import type { ContextMenuItemEntry, MenuTarget } from "../../extensions/points";
import { reportPluginError } from "./host";

/** The plugin block of a context menu: a separator, then one button per entry.
 *  Renders nothing when there are no entries, so a menu with no plugins is unchanged. */
export function PluginMenuItems({
  items,
  target,
  close,
}: {
  items: readonly ContextMenuItemEntry[];
  target: MenuTarget;
  close: () => void;
}) {
  if (items.length === 0) return null;
  return (
    <>
      <div className="context-menu-sep" />
      {items.map((entry) => (
        <button
          key={entry.id}
          className={entry.danger ? "danger" : undefined}
          onClick={() => {
            close();
            try {
              entry.run(target);
            } catch (e) {
              reportPluginError(entry.pluginId, "menu:" + entry.id, e);
            }
          }}
        >
          {entry.label}
        </button>
      ))}
    </>
  );
}
