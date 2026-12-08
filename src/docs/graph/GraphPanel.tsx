import { useState } from "react";
import { Switch } from "../../components/ui";
import { PROJECT_PALETTE } from "../../layout";
import type { LocalOptions } from "./local";
import { RANGES, type GraphSettings } from "./settings";

type Section = "filters" | "groups" | "display" | "forces";

function Toggle({ label, on, set }: { label: string; on: boolean; set(on: boolean): void }) {
  return (
    <div className="docs-graph-row">
      <span>{label}</span>
      <Switch checked={on} onChange={set} label={label} />
    </div>
  );
}

function Slider({
  label,
  value,
  range,
  step,
  set,
}: {
  label: string;
  value: number;
  range: readonly [number, number];
  step: number;
  set(v: number): void;
}) {
  return (
    <label className="docs-graph-slider">
      <span>{label}</span>
      <input type="range" min={range[0]} max={range[1]} step={step} value={value} onChange={(e) => set(Number(e.target.value))} />
    </label>
  );
}

/** The graph's settings: the four groups Obsidian has. Changes are kept on this computer. */
export function GraphPanel({
  settings,
  changed,
  onChange,
  onReset,
  local,
  onLocal,
  onReplay,
  replaying,
  count,
}: {
  settings: GraphSettings;
  /** True once the settings differ from the vault's own by something done here. */
  changed: boolean;
  onChange(next: GraphSettings): void;
  onReset(): void;
  /** Present for a note's own graph. */
  local: LocalOptions | null;
  onLocal(next: LocalOptions): void;
  onReplay(): void;
  replaying: boolean;
  count: number;
}) {
  const [shown, setShown] = useState(false);
  const [open, setOpen] = useState<Record<Section, boolean>>({ filters: true, groups: false, display: false, forces: false });
  const set = <K extends keyof GraphSettings>(key: K, value: GraphSettings[K]) => onChange({ ...settings, [key]: value });
  const head = (id: Section, label: string) => (
    <button className="docs-graph-section" aria-expanded={open[id]} onClick={() => setOpen({ ...open, [id]: !open[id] })}>
      <span className={`docs-graph-chev${open[id] ? " open" : ""}`}>›</span>
      {label}
    </button>
  );

  if (!shown) {
    return (
      <button className="docs-graph-gear" onClick={() => setShown(true)} aria-label="Graph settings" title="Graph settings">
        ⚙
      </button>
    );
  }

  return (
    <aside className="docs-graph-panel">
      <div className="docs-graph-panel-head">
        <span>
          {count} {count === 1 ? "node" : "nodes"}
        </span>
        <button className="docs-graph-x" onClick={() => setShown(false)} aria-label="Close graph settings">
          ×
        </button>
      </div>

      {head("filters", "Filters")}
      {open.filters && (
        <div className="docs-graph-group">
          {local === null && (
            <input
              className="docs-graph-search"
              placeholder="Search: words, tag:, path:, file:"
              spellCheck={false}
              value={settings.query}
              onChange={(e) => set("query", e.target.value)}
            />
          )}
          {local !== null && (
            <>
              <Slider label={`Depth ${local.depth}`} value={local.depth} range={[1, 5]} step={1} set={(depth) => onLocal({ ...local, depth })} />
              <Toggle label="Incoming links" on={local.incoming} set={(incoming) => onLocal({ ...local, incoming })} />
              <Toggle label="Outgoing links" on={local.outgoing} set={(outgoing) => onLocal({ ...local, outgoing })} />
              <Toggle label="Neighbour links" on={local.neighbourLinks} set={(neighbourLinks) => onLocal({ ...local, neighbourLinks })} />
            </>
          )}
          <Toggle label="Tags" on={settings.showTags} set={(v) => set("showTags", v)} />
          <Toggle label="Attachments" on={settings.showAttachments} set={(v) => set("showAttachments", v)} />
          <Toggle label="Existing files only" on={settings.existingOnly} set={(v) => set("existingOnly", v)} />
          {local === null && <Toggle label="Orphans" on={settings.showOrphans} set={(v) => set("showOrphans", v)} />}
        </div>
      )}

      {head("groups", "Groups")}
      {open.groups && (
        <div className="docs-graph-group">
          {settings.groups.map((g, i) => (
            <div className="docs-graph-groupitem" key={i}>
              <div className="docs-graph-row">
                <input
                  className="docs-graph-search"
                  placeholder="tag:, path:, file: or words"
                  spellCheck={false}
                  value={g.query}
                  onChange={(e) =>
                    set(
                      "groups",
                      settings.groups.map((x, j) => (j === i ? { ...x, query: e.target.value } : x)),
                    )
                  }
                />
                <button
                  className="docs-graph-x"
                  aria-label="Remove this group"
                  onClick={() =>
                    set(
                      "groups",
                      settings.groups.filter((_, j) => j !== i),
                    )
                  }
                >
                  ×
                </button>
              </div>
              <div className="docs-graph-swatches" role="radiogroup" aria-label="Group colour">
                {/* A colour the vault's own file gave is offered beside Conduit's. */}
                {[...(PROJECT_PALETTE.some((c) => c.value === g.colour) ? [] : [{ value: g.colour, label: "From the vault" }]), ...PROJECT_PALETTE].map((c) => (
                  <button
                    key={c.value}
                    role="radio"
                    aria-checked={g.colour === c.value}
                    aria-label={c.label}
                    title={c.label}
                    className={`docs-graph-swatch${g.colour === c.value ? " on" : ""}`}
                    style={{ background: c.value }}
                    onClick={() =>
                      set(
                        "groups",
                        settings.groups.map((x, j) => (j === i ? { ...x, colour: c.value } : x)),
                      )
                    }
                  />
                ))}
              </div>
            </div>
          ))}
          <button
            className="docs-btn"
            onClick={() => set("groups", [...settings.groups, { query: "", colour: PROJECT_PALETTE[settings.groups.length % PROJECT_PALETTE.length].value }])}
          >
            New group
          </button>
        </div>
      )}

      {head("display", "Display")}
      {open.display && (
        <div className="docs-graph-group">
          <Toggle label="Arrows" on={settings.arrows} set={(v) => set("arrows", v)} />
          <Slider label="Text fade threshold" value={settings.textFade} range={RANGES.textFade} step={0.1} set={(v) => set("textFade", v)} />
          <Slider label="Node size" value={settings.nodeSize} range={RANGES.nodeSize} step={0.1} set={(v) => set("nodeSize", v)} />
          <Slider label="Link thickness" value={settings.linkThickness} range={RANGES.linkThickness} step={0.1} set={(v) => set("linkThickness", v)} />
          {local === null && (
            <button className="docs-btn" onClick={onReplay} disabled={replaying}>
              {replaying ? "Replaying…" : "Animate"}
            </button>
          )}
        </div>
      )}

      {head("forces", "Forces")}
      {open.forces && (
        <div className="docs-graph-group">
          <Slider label="Centre force" value={settings.centreForce} range={RANGES.centreForce} step={0.01} set={(v) => set("centreForce", v)} />
          <Slider label="Repel force" value={settings.repelForce} range={RANGES.repelForce} step={0.1} set={(v) => set("repelForce", v)} />
          <Slider label="Link force" value={settings.linkForce} range={RANGES.linkForce} step={0.01} set={(v) => set("linkForce", v)} />
          <Slider label="Link distance" value={settings.linkDistance} range={RANGES.linkDistance} step={1} set={(v) => set("linkDistance", v)} />
        </div>
      )}

      {changed && (
        <button className="docs-btn docs-graph-reset" onClick={onReset} title="Use the settings this vault has in Obsidian">
          Use the vault's own settings
        </button>
      )}
    </aside>
  );
}
