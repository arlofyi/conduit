import { Input } from "@headlessui/react";
import {
  CONNECTOR_NAME_MAX_LENGTH,
  type CatalogEntry,
  type ConnectRequest,
  type Connector,
  type Project,
} from "@rooms/shared";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { openTokenPage, useConnect, useSignIn } from "@agents/api/mutations";
import { useCatalog, useConnectors } from "@agents/api/queries";
import { CheckIcon, ExternalIcon, SearchIcon } from "@agents/components/RoomsIcons";
import { Avatar, Button, Modal, Notice, Skeleton, Spinner, TextField } from "@agents/components/ui";
import { cn } from "@agents/lib/cn";
import { catalogSections, tintOf } from "./catalogSections";

interface ConnectDialogProps {
  open: boolean;
  onClose: () => void;
  /** Called with the service's agent once it is connected and ready to talk to. */
  onConnected: (agent: Project) => void;
}

/**
 * Connecting a service. You pick one from the collection, sign in on the
 * service's own page if it asks, and it joins the sidebar as someone you can
 * talk to. A service that is not in the collection can be added by address.
 */
export function ConnectDialog({ open, onClose, onConnected }: ConnectDialogProps) {
  return (
    <Modal open={open} onClose={onClose} title="Connect a service" wide>
      {/* Mounted only while open, so the search and any half-typed token start blank each time. */}
      {open && <ConnectFlow onClose={onClose} onConnected={onConnected} />}
    </Modal>
  );
}

function ConnectFlow({ onClose, onConnected }: Omit<ConnectDialogProps, "open">) {
  const catalog = useCatalog();
  const connectors = useConnectors();
  const connect = useConnect();

  const [search, setSearch] = useState("");
  /** The service being connected right now, by catalog id, or "custom". */
  const [connecting, setConnecting] = useState<string | null>(null);
  /** The connector whose sign-in you have gone to the browser for. */
  const [signingIn, setSigningIn] = useState<Project | null>(null);
  const [addingOwn, setAddingOwn] = useState(false);

  const sections = useMemo(() => catalogSections(catalog.data?.entries ?? [], search), [catalog.data, search]);
  const connectorOf = useMemo(
    () => new Map(connectors.data?.connectors.map((connector) => [connector.catalogId, connector])),
    [connectors.data],
  );

  // The sign-in finishes in your browser. The list of connectors is polled while one is waiting, and this
  // is where the dialog notices that the one it sent you off for has come back connected.
  const signedIn = connectors.data?.connectors.find(
    (connector) => connector.projectId === signingIn?.id && connector.status === "connected",
  );
  useEffect(() => {
    if (!signedIn || !signingIn) return;
    onClose();
    onConnected(signingIn);
  }, [signedIn, signingIn, onClose, onConnected]);

  async function run(key: string, request: ConnectRequest) {
    if (connect.isMutating) return;

    setConnecting(key);
    try {
      const { agent, connector } = await connect.trigger(request);
      if (connector.status === "connected") {
        onClose();
        onConnected(agent);
      } else {
        setSigningIn(agent);
      }
    } catch {
      // The reason is on screen, above the list.
    } finally {
      setConnecting(null);
    }
  }

  return (
    <div className="tw:flex tw:min-h-0 tw:flex-col">
      <div className="tw:flex tw:flex-col tw:gap-3 tw:px-[22px] tw:pb-3">
        <p className="tw:text-note tw:leading-normal tw:text-mid">
          A connected service gets a chat of its own in the sidebar. Ask it what is going on there, or to do
          something, and it works through the service's own tools. Your coding agents can be given the same tools in
          Settings, under MCP servers. Every one here is run by the company behind it.
        </p>

        <label className="tw:flex tw:h-[30px] tw:items-center tw:gap-2 tw:rounded-control tw:border tw:border-line tw:bg-sidebar tw:px-2 tw:transition-colors tw:duration-[120ms] tw:focus-within:border-accent tw:hover:border-accent-line">
          <SearchIcon className="tw:text-dim" />
          <Input
            autoFocus
            value={search}
            aria-label="Find a service"
            placeholder="Find a service"
            onChange={(event) => setSearch(event.target.value)}
            className="tw:min-w-0 tw:flex-1 tw:bg-transparent tw:text-ui tw:text-bright tw:outline-none tw:placeholder:text-dim"
          />
        </label>

        {connect.error && <Notice tone="error">{connect.error.message}</Notice>}
        {signingIn && !signedIn && (
          <WaitingForSignIn
            agent={signingIn}
            problem={connectors.data?.connectors.find((connector) => connector.projectId === signingIn.id)?.problem ?? null}
          />
        )}
      </div>

      {/* A fixed height, so the dialog does not jump as a search narrows the list. */}
      <div className="tw:h-[420px] tw:min-h-0 tw:shrink tw:overflow-y-auto tw:px-[22px] tw:pb-2">
        {catalog.isLoading && <CatalogSkeleton />}

        {catalog.error && (
          <Notice tone="error" actions={<Button onClick={() => void catalog.mutate()}>Try again</Button>}>
            {/* The engine's own reason (not built in, could not start) beside ours: this dialog
                also opens from Settings, MCP servers, where nothing else says it. */}
            The list of services could not be loaded. {catalog.error.message}
          </Notice>
        )}

        {sections.map((section) => (
          <section key={section.category} className="tw:mb-4 tw:animate-fade-in">
            <h3 className="tw:mb-1.5 tw:text-label tw:font-medium tw:uppercase tw:tracking-[0.06em] tw:text-dim">{section.category}</h3>
            <ul className="tw:grid tw:grid-cols-1 tw:gap-1.5 tw:sm:grid-cols-2">
              {section.entries.map((entry) => (
                <li key={entry.id}>
                  <ServiceCard
                    entry={entry}
                    connector={connectorOf.get(entry.id)}
                    busy={connecting === entry.id}
                    blocked={connect.isMutating}
                    onConnect={(token) => void run(entry.id, { catalogId: entry.id, token })}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}

        {catalog.data && sections.length === 0 && (
          <p className="tw:py-6 tw:text-center tw:text-ui tw:text-dim">
            Nothing in the collection matches. If the service runs its own server, add it by address below.
          </p>
        )}
      </div>

      <footer className="tw:flex tw:shrink-0 tw:flex-col tw:gap-3 tw:border-t tw:border-line tw:px-[22px] tw:py-4">
        {addingOwn ? (
          <OwnServiceForm
            busy={connecting === "custom"}
            blocked={connect.isMutating}
            onCancel={() => setAddingOwn(false)}
            onConnect={(request) => void run("custom", request)}
          />
        ) : (
          <div className="tw:flex tw:items-center tw:gap-2">
            <Button variant="ghost" className="tw:mr-auto" onClick={() => setAddingOwn(true)}>
              Add one by address
            </Button>
            <Button size="md" variant="ghost" onClick={onClose}>
              Done
            </Button>
          </div>
        )}
      </footer>
    </div>
  );
}

/**
 * `problem` is what the engine stored when the service refused the sign-in (it does not
 * reject for that; it keeps the sentence). Shown here, or the notice would go on saying
 * "finish signing in" about a sign-in that never opened.
 */
function WaitingForSignIn({ agent, problem }: { agent: Project; problem: string | null }) {
  const signIn = useSignIn(agent.id);
  const reason = signIn.error?.message ?? problem;

  if (reason) {
    return (
      <Notice
        tone="error"
        actions={
          <Button loading={signIn.isMutating} onClick={() => void signIn.trigger().catch(() => undefined)}>
            Try again
          </Button>
        }
      >
        {reason}
      </Notice>
    );
  }

  return (
    <Notice
      actions={
        <Button loading={signIn.isMutating} onClick={() => void signIn.trigger().catch(() => undefined)}>
          Open it again
        </Button>
      }
    >
      <span className="tw:flex tw:items-center tw:gap-2">
        <Spinner size={11} />
        Finish signing in to {agent.displayName} in your browser. This closes by itself when you are done.
      </span>
    </Notice>
  );
}

interface ServiceCardProps {
  entry: CatalogEntry;
  /** Set when this service is already in your workspace. */
  connector: Connector | undefined;
  busy: boolean;
  /** Another service is being connected, so this one has to wait. */
  blocked: boolean;
  onConnect: (token?: string) => void;
}

function ServiceCard({ entry, connector, busy, blocked, onConnect }: ServiceCardProps) {
  // Here and not in the button, so the reason a sign-in failed has the card's width to
  // be read in. With no connector the id names nothing and is never triggered.
  const signIn = useSignIn(connector?.projectId ?? "none");
  // The engine stores why the service refused (`problem`) and answers 200; a failure to
  // reach the engine at all is the mutation's own error.
  const signInProblem =
    connector && connector.status !== "connected" ? (signIn.error?.message ?? connector.problem) : null;
  const [token, setToken] = useState("");
  const [askingToken, setAskingToken] = useState(false);
  const needsToken = entry.auth === "token";

  function submit(event: FormEvent) {
    event.preventDefault();
    if (token.trim().length >= 8) onConnect(token.trim());
  }

  return (
    <div
      className={cn(
        "tw:flex tw:flex-col tw:gap-2 tw:rounded-card tw:border tw:border-line tw:bg-sidebar tw:p-2.5 tw:transition-[border-color,translate,box-shadow] tw:duration-200 tw:ease-settle",
        !connector && "tw:hover:-translate-y-px tw:hover:border-accent-line tw:hover:shadow-menu",
      )}
    >
      <div className="tw:flex tw:items-start tw:gap-2.5">
        <Avatar name={entry.name} color={tintOf(entry.id)} size={26} className="tw:mt-px" />
        <div className="tw:min-w-0 tw:flex-1">
          <p className="tw:truncate tw:text-ui tw:font-medium tw:text-bright">{entry.name}</p>
          <p className="tw:line-clamp-2 tw:min-h-[2lh] tw:text-label tw:leading-[1.35] tw:text-dim">{entry.summary}</p>
        </div>

        {connector ? (
          <ConnectedMark
            connector={connector}
            busy={signIn.isMutating}
            onSignIn={() => void signIn.trigger().catch(() => undefined)}
          />
        ) : (
          <Button
            loading={busy}
            disabled={blocked || askingToken}
            onClick={() => (needsToken ? setAskingToken(true) : onConnect())}
          >
            {busy ? "Connecting" : "Connect"}
          </Button>
        )}
      </div>

      {signInProblem && (
        <p role="alert" className="tw:select-text tw:text-label tw:leading-[1.35] tw:text-bad">
          {signInProblem}
        </p>
      )}

      {askingToken && !connector && entry.token && (
        <form onSubmit={submit} className="tw:flex tw:animate-rise-in tw:flex-col tw:gap-2">
          <Input
            autoFocus
            type="password"
            value={token}
            autoComplete="off"
            aria-label={`${entry.name} ${entry.token.label}`}
            placeholder={entry.token.label}
            onChange={(event) => setToken(event.target.value)}
            className="tw:h-[28px] tw:rounded-control tw:border tw:border-line tw:bg-panel tw:px-2 tw:text-ui tw:text-bright tw:outline-none tw:transition-colors tw:duration-[120ms] tw:placeholder:text-dim tw:focus:border-accent"
          />
          <div className="tw:flex tw:items-center tw:gap-2">
            <button
              type="button"
              onClick={() => void openTokenPage(entry.id).catch(() => undefined)}
              className="tw:mr-auto tw:inline-flex tw:cursor-pointer tw:items-center tw:gap-1 tw:text-label tw:text-accent tw:hover:underline"
            >
              Make one <ExternalIcon size={10} />
            </button>
            <Button variant="ghost" onClick={() => setAskingToken(false)}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" loading={busy} disabled={blocked || token.trim().length < 8}>
              Connect
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** How a service you already connected stands. One still waiting on its sign-in can be sent there again. */
function ConnectedMark({ connector, busy, onSignIn }: { connector: Connector; busy: boolean; onSignIn: () => void }) {
  if (connector.status === "connected") {
    return (
      <span className="tw:inline-flex tw:animate-pop-in tw:items-center tw:gap-1 tw:text-label tw:text-good">
        <CheckIcon size={11} /> Connected
      </span>
    );
  }

  return (
    <Button loading={busy} onClick={onSignIn}>
      Sign in
    </Button>
  );
}

interface OwnServiceFormProps {
  busy: boolean;
  blocked: boolean;
  onCancel: () => void;
  onConnect: (request: ConnectRequest) => void;
}

/** For a service that is not in the collection: its name, where its server is, and a token if it takes one. */
function OwnServiceForm({ busy, blocked, onCancel, onConnect }: OwnServiceFormProps) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");

  const ready = name.trim().length >= 2 && url.trim().length >= 8;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || blocked) return;
    onConnect({ name: name.trim(), url: url.trim(), token: token.trim() || undefined });
  }

  return (
    <form onSubmit={submit} className="tw:flex tw:animate-rise-in tw:flex-col tw:gap-3">
      <div className="tw:grid tw:grid-cols-1 tw:gap-3 tw:sm:grid-cols-[1fr_1.6fr]">
        <TextField
          label="Name"
          autoFocus
          value={name}
          maxLength={CONNECTOR_NAME_MAX_LENGTH}
          placeholder="Our API"
          onChange={(event) => setName(event.target.value)}
        />
        <TextField
          label="Address of its MCP server"
          value={url}
          placeholder="https://mcp.example.com/mcp"
          onChange={(event) => setUrl(event.target.value)}
        />
      </div>
      <TextField
        label="Token"
        type="password"
        autoComplete="off"
        value={token}
        hint="Only if it takes one. Leave it empty for a service you sign in to, or one that asks for nothing."
        onChange={(event) => setToken(event.target.value)}
      />
      <p className="tw:text-note tw:leading-normal tw:text-dim">
        Whoever runs this server sees what its connector sends it, and the connector acts on what it sends back.
        Add only a server you trust.
      </p>
      <div className="tw:flex tw:items-center tw:justify-end tw:gap-2">
        <Button size="md" variant="ghost" onClick={onCancel}>
          Back
        </Button>
        <Button size="md" variant="primary" type="submit" disabled={!ready || blocked} loading={busy}>
          Connect
        </Button>
      </div>
    </form>
  );
}

function CatalogSkeleton() {
  return (
    <div aria-label="Loading the collection" className="tw:grid tw:grid-cols-1 tw:gap-1.5 tw:sm:grid-cols-2">
      {Array.from({ length: 8 }, (_, index) => (
        <Skeleton key={index} className="tw:h-[58px] tw:rounded-card" />
      ))}
    </div>
  );
}
