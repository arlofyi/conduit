import type { BrowserTab } from "@rooms/shared";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useSWRConfig } from "swr";
import { ApiError } from '@agents/api/client';
import { browserActions, setBrowserShown } from "@agents/api/browserLive";
import { useBrowser } from "@agents/api/queries";
import { CloseIcon, PlusIcon, RefreshIcon } from "@agents/components/Icons";
import { ArrowLeftIcon, ArrowRightIcon, ExternalIcon, GlobeIcon } from "@agents/components/RoomsIcons";
import { Button, EmptyState, IconButton, Notice, Skeleton, Spinner } from "@agents/components/ui";
import { DockFrame } from "@agents/features/dock/DockFrame";
import { useWorkspace } from "@agents/features/workspace/useWorkspace";
import { cn } from "@agents/lib/cn";
import { openOutside } from "@agents/lib/openOutside";
import { BrowserView } from "./BrowserView";

/**
 * The browser inside the app, docked beside the conversation. It has its own
 * sign-ins and none of yours. You drive it with the mouse and the keys, and
 * an agent can drive it too, where you can watch and take over.
 *
 * This file is the frame: the tabs, the address bar, and which of loading,
 * failed, empty or a page to draw. The page is BrowserView.
 */
export function BrowserDock({ onClose, onUnavailable }: { onClose: () => void; onUnavailable: () => void }) {
  const { mutate } = useSWRConfig();
  const { contacts } = useWorkspace();
  const { data, error, isLoading, mutate: reload } = useBrowser();
  const [problem, setProblem] = useState<string | null>(null);

  const act = useMemo(() => browserActions(mutate), [mutate]);
  /** Runs something asked of the browser and says why if it would not. */
  const attempt = (work: Promise<unknown>) =>
    void work.then(
      () => setProblem(null),
      // Chrome or its driver went away while this was open. The dock says what is missing instead.
      (cause: Error) => (cause instanceof ApiError && cause.code === "browser_unavailable" ? onUnavailable() : setProblem(cause.message)),
    );

  // Open here, with or without a tab yet.
  useEffect(() => {
    setBrowserShown(true);
    return () => setBrowserShown(false);
  }, []);

  // The same, when it is the first read that is refused.
  const gone = error instanceof ApiError && error.code === "browser_unavailable";
  useEffect(() => {
    if (gone) onUnavailable();
  }, [gone, onUnavailable]);

  const browser = data?.browser;
  const tab = browser?.tabs.find((entry) => entry.id === browser.activeId) ?? null;
  const driver = browser?.drivenBy ? (contacts.find(({ project }) => project.id === browser.drivenBy)?.project.displayName ?? "An agent") : null;

  return (
    <DockFrame
      label="Browser"
      thing="the browser"
      onClose={onClose}
      heading={
        <Tabs
          tabs={browser?.tabs ?? []}
          activeId={browser?.activeId ?? null}
          onActivate={(tabId) => attempt(act.activate(tabId))}
          onClose={(tabId) => attempt(act.close(tabId))}
          onNew={() => attempt(act.open())}
        />
      }
    >
      {tab && (
        <AddressBar
          // Keyed by where the tab is, so going somewhere replaces what the field holds.
          key={`${tab.id}:${tab.url}`}
          tab={tab}
          onGo={(url) => attempt(act.navigate(tab.id, { url }))}
          onStep={(go) => attempt(act.navigate(tab.id, { go }))}
        />
      )}

      {problem && (
        <Notice tone="error" className="tw:m-2" actions={<Button size="sm" variant="ghost" onClick={() => setProblem(null)}>Dismiss</Button>}>
          {problem}
        </Notice>
      )}

      {isLoading ? (
        <div className="tw:flex tw:flex-col tw:gap-3 tw:p-5" aria-hidden>
          <Skeleton className="tw:h-4 tw:w-2/5" />
          <Skeleton className="tw:h-40 tw:w-full" />
        </div>
      ) : error && !browser ? (
        <div className="tw:p-4">
          <Notice tone="error" actions={<Button onClick={() => void reload()}>Try again</Button>}>
            The browser could not be reached. {error.message}
          </Notice>
        </div>
      ) : tab ? (
        <BrowserView key={tab.id} tab={tab} drivenBy={driver} />
      ) : (
        <Start onGo={(url) => attempt(act.open(url))} />
      )}
    </DockFrame>
  );
}

interface TabsProps {
  tabs: BrowserTab[];
  activeId: string | null;
  onActivate: (tabId: string) => void;
  onClose: (tabId: string) => void;
  onNew: () => void;
}

function Tabs({ tabs, activeId, onActivate, onClose, onNew }: TabsProps) {
  return (
    <div role="tablist" aria-label="Browser tabs" className="tw:flex tw:min-w-0 tw:items-center tw:gap-1">
      {tabs.map((tab) => {
        const active = tab.id === activeId;

        return (
          <div
            key={tab.id}
            className={cn(
              "tw:group/tab tw:flex tw:h-[26px] tw:min-w-0 tw:max-w-44 tw:animate-pop-in tw:items-center tw:rounded-control tw:pl-2 tw:pr-1 tw:transition-colors tw:duration-[120ms]",
              active ? "tw:bg-selection tw:text-bright" : "tw:text-mid tw:hover:bg-hover tw:hover:text-bright",
            )}
          >
            <button type="button" role="tab" aria-selected={active} onClick={() => onActivate(tab.id)} className="tw:flex tw:min-w-0 tw:cursor-pointer tw:items-center tw:gap-1.5 tw:outline-none">
              {tab.loading ? <Spinner size={11} /> : <GlobeIcon size={11} className="tw:shrink-0" />}
              <span className="tw:truncate tw:text-ui">{tab.title}</span>
            </button>
            <button
              type="button"
              aria-label={`Close ${tab.title}`}
              onClick={() => onClose(tab.id)}
              className={cn(
                "tw:ml-1 tw:flex tw:size-4 tw:shrink-0 tw:cursor-pointer tw:items-center tw:justify-center tw:rounded-row tw:text-dim tw:transition-[opacity,color,background-color] tw:duration-100 tw:hover:bg-hover tw:hover:text-bright",
                !active && "tw:opacity-0 tw:focus-visible:opacity-100 tw:group-hover/tab:opacity-100",
              )}
            >
              <CloseIcon size={9} />
            </button>
          </div>
        );
      })}

      <IconButton label="New tab" onClick={onNew}>
        <PlusIcon size={12} />
      </IconButton>
    </div>
  );
}

interface AddressBarProps {
  tab: BrowserTab;
  onGo: (url: string) => void;
  onStep: (go: "back" | "forward" | "reload") => void;
}

/** Back, forward, again, and where the tab is. Typing an address and pressing Enter goes there. */
function AddressBar({ tab, onGo, onStep }: AddressBarProps) {
  const blank = tab.url === "about:blank";
  const [typed, setTyped] = useState(blank ? "" : tab.url);
  const [editing, setEditing] = useState(false);

  function go(event: FormEvent) {
    event.preventDefault();
    if (typed.trim()) onGo(typed.trim());
  }

  return (
    <div className="tw:flex tw:shrink-0 tw:items-center tw:gap-0.5 tw:border-b tw:border-line/60 tw:px-2 tw:py-1.5">
      <IconButton label="Back" onClick={() => onStep("back")}>
        <ArrowLeftIcon size={12} />
      </IconButton>
      <IconButton label="Forward" onClick={() => onStep("forward")}>
        <ArrowRightIcon size={12} />
      </IconButton>
      <IconButton label="Load the page again" onClick={() => onStep("reload")}>
        <RefreshIcon size={12} />
      </IconButton>

      <form onSubmit={go} className="tw:mx-1 tw:min-w-0 tw:flex-1">
        <input
          // A new tab is for going somewhere, so its address is where the keyboard starts.
          autoFocus={blank}
          value={editing || blank ? typed : hostOf(tab.url)}
          placeholder="Search or type an address"
          aria-label="Address"
          spellCheck={false}
          onFocus={(event) => (setEditing(true), requestAnimationFrame(() => event.target.select()))}
          onBlur={() => setEditing(false)}
          onChange={(event) => setTyped(event.target.value)}
          className={cn(
            "tw:h-[26px] tw:w-full tw:rounded-control tw:border tw:border-transparent tw:bg-sidebar tw:px-3 tw:text-ui tw:outline-none tw:transition-colors tw:duration-[120ms] tw:placeholder:text-dim tw:focus:border-accent-line",
            editing ? "tw:text-left tw:text-bright" : "tw:text-center tw:text-mid",
          )}
        />
      </form>

      <IconButton label="Open this page in your own browser" onClick={() => !blank && openOutside(tab.url)}>
        <ExternalIcon size={12} />
      </IconButton>
    </div>
  );
}

/** What the dock says before there is a tab: what this browser is, and a place to say where to go. */
function Start({ onGo }: { onGo: (url: string) => void }) {
  const [typed, setTyped] = useState("");
  const [going, setGoing] = useState(false);

  // The browser is started by the first tab, which takes a second or two.
  useEffect(() => setGoing(false), []);

  return (
    <EmptyState icon={<GlobeIcon size={30} />} title="A browser of its own">
      <span className="tw:block">
        It keeps its own sign-ins, apart from yours. Browse here yourself, or ask an agent to: you will see it work, and can take over at any moment.
      </span>
      <form
        className="tw:mx-auto tw:mt-4 tw:flex tw:w-full tw:max-w-sm tw:items-center tw:gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!typed.trim()) return;
          setGoing(true);
          onGo(typed.trim());
        }}
      >
        <input
          autoFocus
          value={typed}
          placeholder="example.com"
          aria-label="Address"
          spellCheck={false}
          onChange={(event) => setTyped(event.target.value)}
          className="tw:h-[30px] tw:min-w-0 tw:flex-1 tw:rounded-control tw:border tw:border-line tw:bg-sidebar tw:px-3 tw:text-ui tw:text-bright tw:outline-none tw:transition-colors tw:duration-[120ms] tw:placeholder:text-dim tw:focus:border-accent"
        />
        <Button variant="primary" size="md" type="submit" loading={going}>
          Go
        </Button>
      </form>
    </EmptyState>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

