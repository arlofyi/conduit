(() => {
  "use strict";

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- downloads: name the visitor's platform, link the real installer ---------- */

  const ua = navigator.userAgent;
  const handheld = /Android|iPhone|iPad/i.test(ua);
  const os = handheld ? null : /Mac/i.test(ua) ? "mac" : /Win/i.test(ua) ? "win" : /Linux|X11/i.test(ua) ? "linux" : null;
  const ASSET = {
    mac: /universal\.dmg$/,
    win: /\.msi$/,
    linux: /\.deb$/,
    appimage: /\.AppImage$/,
    apk: /\.apk$/,
  };

  // Every download group offers all three desktops; the visitor's own is the solid button.
  if (os)
    $$("[data-os]").forEach((a) => {
      const mine = a.dataset.os === os;
      a.classList.toggle("btn-solid", mine);
      a.classList.toggle("btn-ghost", !mine);
    });

  if ($("[data-version], [data-asset]")) {
    fetch("https://api.github.com/repos/arlofyi/conduit/releases/latest", { headers: { Accept: "application/vnd.github+json" } })
      .then((r) => (r.ok ? r.json() : null))
      .then((rel) => {
        if (!rel || !rel.tag_name) return;
        $$("[data-version]").forEach((el) => (el.textContent = rel.tag_name));
        const find = (key) => (rel.assets || []).find((a) => ASSET[key].test(a.name));
        $$("[data-asset]").forEach((a) => {
          const asset = find(a.dataset.asset);
          if (asset) a.href = asset.browser_download_url;
        });
      })
      .catch(() => {});
  }

  /* ---------- feature tabs (home) ---------- */

  const featTabs = $$(".feat-btn");
  const selectFeat = (tab, focus) => {
    featTabs.forEach((t) => {
      const on = t === tab;
      t.setAttribute("aria-selected", on);
      t.tabIndex = on ? 0 : -1;
      $("#" + t.getAttribute("aria-controls")).hidden = !on;
    });
    if (focus) tab.focus();
  };
  featTabs.forEach((tab, i) => {
    tab.addEventListener("click", () => selectFeat(tab));
    tab.addEventListener("keydown", (e) => {
      const d = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      selectFeat(featTabs[(i + d + featTabs.length) % featTabs.length], true);
    });
  });

  /* ---------- changelog filter ---------- */

  const filters = $$("[data-filter]");
  filters.forEach((btn) =>
    btn.addEventListener("click", () => {
      const kind = btn.dataset.filter;
      filters.forEach((b) => b.setAttribute("aria-pressed", b === btn));
      $$(".log-rel").forEach((rel) => {
        let shown = 0;
        $$("li", rel).forEach((li) => {
          li.hidden = !!kind && li.dataset.kind !== kind;
          if (!li.hidden) shown++;
        });
        rel.hidden = shown === 0;
      });
    })
  );

  /* ---------- hero: a simulated Conduit window ---------- */

  const app = $("#app");
  if (!app) return;

  const ask = $("#ask");
  const hint = $("#stage-hint");
  const needsCount = $("[data-needs-count]");
  const IDS = ["a", "b", "c", "d"];
  const LABEL = { working: "working", needs: "needs you", done: "finished" };
  const RANK = { needs: 0, done: 1, working: 2 };
  const MAX_LINES = 16;

  const host = (id) => $(`.host[data-pane="${id}"]`);
  const tab = (id) => $(`.tab[data-tab="${id}"]`);
  const sess = (id) => $(`.sess[data-sess="${id}"]`);
  const term = (id) => $(".term", host(id));

  const print = (id, cls, html) => {
    const t = term(id);
    const line = document.createElement("div");
    line.className = cls;
    line.innerHTML = html;
    t.append(line);
    while (t.children.length > MAX_LINES) t.firstChild.remove();
  };

  // A session's state shows in three places, as in the app: its tab, its sidebar
  // row, and its project's rollup. The project list is reordered with CSS `order`.
  const setState = (id, state) => {
    host(id).dataset.state = state;
    tab(id).dataset.state = state;
    sess(id).dataset.state = state;
    $$(".proj").forEach((proj) => {
      const states = $$(".sess", proj).map((s) => s.dataset.state);
      const roll = states.sort((x, y) => RANK[x] - RANK[y])[0];
      proj.dataset.roll = roll;
      $(".roll", proj).textContent = LABEL[roll];
    });
    needsCount.textContent = $$('.sess[data-state="needs"]').length;
  };

  // Show a session in its own group. Terminals are never removed, only hidden.
  const activate = (id) => {
    const group = host(id).closest(".group");
    $$(".host", group).forEach((h) => h.toggleAttribute("data-active", h.dataset.pane === id));
    $$(".tab", group).forEach((t) => t.setAttribute("aria-selected", t.dataset.tab === id));
    IDS.forEach((s) => sess(s).toggleAttribute("data-active", host(s).hasAttribute("data-active")));
  };
  IDS.forEach((id) => {
    tab(id).addEventListener("click", () => activate(id));
    sess(id).addEventListener("click", () => activate(id));
  });
  activate("a");
  activate("b");

  const tool = (name, rest) => `<b>${name}</b> ${rest}`;
  const SCRIPTS = {
    a: [
      [400, "u", "Redesign checkout as a single column"],
      [900, "d", "Reading the current page and cart helpers"],
      [1200, "t", tool("Read", "src/checkout/Page.tsx")],
      [700, "t", tool("Read", "src/checkout/cart.ts")],
      [1700, "t", tool("Edit", "src/checkout/Page.tsx  +84 -31")],
      [1300, "t", tool("Write", "src/checkout/useAddressSearch.ts")],
      [1500, "t", tool("Bash", "pnpm test checkout")],
      [2100, "g", "  6 passed"],
      [900, "", "Checkout is one column with autocomplete."],
      [200, "done"],
    ],
    b: [
      [700, "u", "Make Stripe webhook retries back off"],
      [1100, "t", tool("Read", "src/webhooks/retry.ts")],
      [1300, "d", "Retries fire instantly, three times."],
      [1500, "a", "? Which retry policy should the webhook use?"],
      [300, "ask"],
    ],
    b2: [
      [900, "t", tool("Edit", "src/webhooks/retry.ts  +22 -6")],
      [1500, "t", tool("Bash", "cargo test webhooks")],
      [2000, "g", "  14 passed"],
      [800, "", "Retries back off with jitter, capped at 60 s."],
      [200, "done"],
    ],
    c: [
      [300, "u", "Find why cart.e2e fails one run in ten"],
      [1000, "t", tool("Bash", "pnpm e2e cart --repeat 20")],
      ...Array.from({ length: 9 }, (_, i) => [
        1150,
        i === 3 || i === 7 ? "a" : "d",
        `  run ${String((i + 1) * 2).padStart(2, " ")} of 20   ${i === 3 || i === 7 ? "failed  waitForSelector timeout" : "passed"}`,
      ]),
      [1200, "d", "Both failures race the address lookup."],
      [1400, "t", tool("Edit", "e2e/cart.e2e.ts  +3 -1")],
      [1600, "g", "  20 of 20 passed"],
      [200, "done"],
    ],
    d: [
      [900, "u", "Load test the invoice endpoint at 400 req/s"],
      [1200, "t", tool("Bash", "k6 run load/invoices.js")],
      [1500, "d", "  100 req/s   p95  62 ms"],
      [1500, "d", "  200 req/s   p95  94 ms"],
      [1500, "d", "  300 req/s   p95 131 ms"],
      [1500, "d", "  400 req/s   p95 180 ms"],
      [1100, "g", "  0 errors in 240,000 requests"],
      [900, "", "p95 is 180 ms at 400 req/s, under target."],
      [200, "done"],
    ],
  };

  let cycle = 0;
  let pendingAnswer = null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const openAsk = (run) => {
    setState("b", "needs");
    activate("b");
    ask.hidden = false;
    hint.innerHTML = "<b>Webhook retries needs you.</b> Answer it.";
    pendingAnswer = (text, by) => {
      if (run !== cycle || !pendingAnswer) return;
      pendingAnswer = null;
      ask.hidden = true;
      print("b", "u", text);
      print("b", "d", by);
      setState("b", "working");
      hint.textContent = by === "answered here" ? "Sent to Webhook retries. That is the whole loop." : "Answered from a phone. That is the whole loop.";
      play("b", SCRIPTS.b2, run);
    };
    if (!reduced) setTimeout(() => pendingAnswer && run === cycle && pendingAnswer("Exponential backoff with jitter", "answered from phone"), 16000);
  };

  async function play(id, script, run) {
    for (const [wait, kind, html] of script) {
      await sleep(wait);
      if (run !== cycle) return;
      if (kind === "done") setState(id, "done");
      else if (kind === "ask") openAsk(run);
      else print(id, kind, html);
    }
  }

  const allDone = () => IDS.every((id) => host(id).dataset.state === "done");

  async function start() {
    const run = ++cycle;
    pendingAnswer = null;
    ask.hidden = true;
    IDS.forEach((id) => {
      term(id).replaceChildren();
      setState(id, "working");
    });
    hint.textContent = "One of them is about to need you.";
    IDS.forEach((id) => play(id, SCRIPTS[id], run));
    while (run === cycle && !allDone()) await sleep(500);
    if (run !== cycle) return;
    await sleep(7000);
    if (run === cycle) start();
  }

  $$("[data-answer]", ask).forEach((b) =>
    b.addEventListener("click", () => pendingAnswer && pendingAnswer(b.dataset.answer, "answered here"))
  );

  if (reduced) {
    // One resolved frame: every script printed at once, the question left open.
    ["a", "c", "d"].forEach((id) => {
      SCRIPTS[id].forEach(([, kind, html]) => (kind === "done" ? setState(id, "done") : print(id, kind, html)));
    });
    SCRIPTS.b.forEach(([, kind, html]) => kind !== "ask" && print("b", kind, html));
    cycle = 1;
    openAsk(1);
    return;
  }

  // Start once the window scrolls into view.
  const io = new IntersectionObserver(
    ([entry]) => {
      if (!entry.isIntersecting) return;
      io.disconnect();
      start();
    },
    { threshold: 0.15 }
  );
  io.observe(app);
  /* ---------- docs: copy a code block ---------- */

  $$(".code .copy").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const code = $("code", btn.parentElement);
      if (!code || !navigator.clipboard) return;
      try {
        await navigator.clipboard.writeText(code.textContent);
        btn.textContent = "Copied";
        btn.classList.add("done");
        setTimeout(() => {
          btn.textContent = "Copy";
          btn.classList.remove("done");
        }, 1600);
      } catch {}
    });
  });
})();
