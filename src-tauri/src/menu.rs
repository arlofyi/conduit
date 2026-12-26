//! Native application menu (macOS-focused).
//!
//! Built once at startup from `lib.rs`'s `setup` closure via [`build`], then wired to
//! [`on_event`] through `app.on_menu_event`. Custom items carry stable string ids and
//! forward to the React frontend as a single `"menu"` event whose payload is the id
//! string (e.g. `"new-session"`, `"theme:warm-dim"`). Native behaviors (services, hide,
//! clipboard, window ops) use `PredefinedMenuItem`s and need no frontend handling.
//!
//! Quit is intentionally a *custom* item: `PredefinedMenuItem::quit` maps to the platform
//! native terminate, which does not reliably route through `RunEvent::ExitRequested`.
//! The custom handler kills every PTY first (mirroring the `ExitRequested` cleanup in
//! `lib.rs`) and only then exits, so no `claude` PTY is ever orphaned.

use std::sync::Arc;

use tauri::menu::{
    CheckMenuItem, CheckMenuItemBuilder, Menu, MenuBuilder, MenuItem, MenuItemBuilder,
    SubmenuBuilder,
};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use crate::pty::PtyManager;

/// File → Auto Save, kept so the window can set its tick.
pub struct AutoSaveItem<R: Runtime>(pub CheckMenuItem<R>);

/// View → Canvas, Task Board and Continuity View, kept so the window can grey out the ones
/// whose view is switched off in Settings (`set_view_menu`). The switches live in the
/// window (per machine), so the three start greyed and the window enables them once it
/// has read them, and again on every change.
pub struct ViewPageItems<R: Runtime> {
    pub canvas: MenuItem<R>,
    pub board: MenuItem<R>,
    pub continuity: MenuItem<R>,
}
use crate::DirtyGuard;

/// Build the full application menu tree (Conduit · File · Edit · View · Window · Help).
pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<Menu<R>> {
    // ---- Conduit (app) menu — first submenu, shown under the app name on macOS ----
    let about = MenuItemBuilder::with_id("about", "About Conduit").build(app)?;
    let settings = MenuItemBuilder::with_id("settings", "Settings…")
        .accelerator("CmdOrCtrl+,")
        .build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "Quit Conduit")
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;
    let app_menu = SubmenuBuilder::new(app, "Conduit")
        .item(&about)
        .item(&settings)
        .separator()
        .services()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .item(&quit)
        .build()?;

    // ---- File ----
    let new_session = MenuItemBuilder::with_id("new-session", "New Session")
        .accelerator("CmdOrCtrl+T")
        .build(app)?;
    let new_project = MenuItemBuilder::with_id("new-project", "New Project…")
        .accelerator("CmdOrCtrl+Shift+N")
        .build(app)?;
    let open_project = MenuItemBuilder::with_id("open-project", "Open Project…")
        .accelerator("CmdOrCtrl+O")
        .build(app)?;
    let clone_repo = MenuItemBuilder::with_id("clone-repo", "Clone Repository…").build(app)?;
    let save = MenuItemBuilder::with_id("save", "Save")
        .accelerator("CmdOrCtrl+S")
        .build(app)?;
    // ⌥⌘S on macOS. Windows/Linux get Ctrl+Shift+S rather than Ctrl+Alt+S: Ctrl+Alt IS
    // AltGr, so the Alt-modified form is the one that collides (see `replace`), while
    // Shift-modified is free and is what the rest of this menu already uses for its
    // second-tier File actions. Leaving it unbound, as it was, meant Save All had no
    // keyboard route at all off macOS.
    let save_all = {
        let b = MenuItemBuilder::with_id("save-all", "Save All");
        #[cfg(target_os = "macos")]
        let b = b.accelerator("Cmd+Alt+S");
        #[cfg(not(target_os = "macos"))]
        let b = b.accelerator("CmdOrCtrl+Shift+S");
        b.build(app)?
    };
    // A tick, because this is a state and not an action. The setting itself lives in the
    // window (per machine, like the other editor preferences), so the item starts
    // unticked and the window sets it once it has read the setting, and again on every
    // change (`set_auto_save_menu`). The item is kept in app state for that.
    let auto_save = CheckMenuItemBuilder::with_id("toggle-auto-save", "Auto Save")
        .checked(false)
        .build(app)?;
    app.manage(AutoSaveItem(auto_save.clone()));
    let close_tab = MenuItemBuilder::with_id("close-tab", "Close Tab")
        .accelerator("CmdOrCtrl+W")
        .build(app)?;
    let reopen_tab = MenuItemBuilder::with_id("reopen-tab", "Reopen Closed Tab")
        .accelerator("CmdOrCtrl+Shift+T")
        .build(app)?;
    let reveal_active =
        MenuItemBuilder::with_id("reveal-active", "Reveal Active File in Tree").build(app)?;
    let quick_open = MenuItemBuilder::with_id("quick-open", "Go to File…")
        .accelerator("CmdOrCtrl+P")
        .build(app)?;
    // A native accelerator rather than a window keydown handler, for the same reason
    // Go to File is one: the palette has to open while a terminal has focus, and xterm
    // consumes key events before they reach the webview.
    let command_palette = MenuItemBuilder::with_id("command-palette", "Command Palette…")
        .accelerator("CmdOrCtrl+K")
        .build(app)?;
    let file_menu = SubmenuBuilder::new(app, "File")
        .item(&new_session)
        .item(&new_project)
        .item(&open_project)
        .item(&clone_repo)
        .separator()
        .item(&command_palette)
        .item(&quick_open)
        .separator()
        .item(&save)
        .item(&save_all)
        .item(&auto_save)
        .item(&close_tab)
        .item(&reopen_tab)
        .separator()
        .item(&reveal_active)
        .build()?;

    // ---- Edit ----
    let find = MenuItemBuilder::with_id("find", "Find")
        .accelerator("CmdOrCtrl+F")
        .build(app)?;
    // Accelerator on macOS only (Cmd+Alt+F, VS Code's mac replace binding). On
    // Windows, Ctrl+Alt+F is indistinguishable from AltGr+F in Win32 accelerator
    // matching — it would swallow ordinary characters (e.g. "[" on Hungarian/Croatian
    // layouts) typed into a live terminal. VS Code's Ctrl+H is backspace in terminals,
    // so no non-mac accelerator; Monaco's own editor-scoped Ctrl+H still works.
    let replace = {
        let b = MenuItemBuilder::with_id("replace", "Find and Replace");
        #[cfg(target_os = "macos")]
        let b = b.accelerator("Cmd+Alt+F");
        b.build(app)?
    };
    let find_in_files = MenuItemBuilder::with_id("find-in-files", "Find in Files")
        .accelerator("CmdOrCtrl+Shift+F")
        .build(app)?;
    // Shift+Alt+F is VS Code's own cross-platform Format binding; unlike plain
    // Alt combos it can't be conflated with AltGr (= Ctrl+Alt) on Win32.
    let format_doc = MenuItemBuilder::with_id("format-document", "Format Document")
        .accelerator("Shift+Alt+F")
        .build(app)?;
    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .separator()
        .item(&find)
        .item(&replace)
        .item(&find_in_files)
        .separator()
        .item(&format_doc)
        .build()?;

    // ---- View (with nested Theme submenu) ----
    // No accelerator on Back/Forward: a native one ignores which element has focus and would
    // take Cmd+[ / Cmd+] from the editor, where they outdent and indent. The keys live in
    // App.tsx's focus-aware handler.
    let nav_back = MenuItemBuilder::with_id("nav-back", "Back").build(app)?;
    let nav_forward = MenuItemBuilder::with_id("nav-forward", "Forward").build(app)?;
    // The pages. No accelerators: the canvas, board and Continuity keys (Shift+Cmd+C/B/K)
    // live in App.tsx's focus-aware handler, because Ctrl+Shift+C is a terminal's copy on
    // Windows and Linux and a native accelerator would take it. Each id has a case in the
    // window's menu listener (`view-*` in App.tsx; the list is `VIEW_PAGE_MENU_IDS`).
    let view_now = MenuItemBuilder::with_id("view-now", "Now").build(app)?;
    let view_work = MenuItemBuilder::with_id("view-work", "Work").build(app)?;
    let view_docs = MenuItemBuilder::with_id("view-docs", "Docs").build(app)?;
    let view_canvas = MenuItemBuilder::with_id("view-canvas", "Canvas")
        .enabled(false)
        .build(app)?;
    let view_board = MenuItemBuilder::with_id("view-board", "Task Board")
        .enabled(false)
        .build(app)?;
    let view_continuity = MenuItemBuilder::with_id("view-continuity", "Continuity View")
        .enabled(false)
        .build(app)?;
    app.manage(ViewPageItems {
        canvas: view_canvas.clone(),
        board: view_board.clone(),
        continuity: view_continuity.clone(),
    });
    let toggle_sidebar = MenuItemBuilder::with_id("toggle-sidebar", "Toggle Sidebar")
        .accelerator("CmdOrCtrl+B")
        .build(app)?;
    let toggle_right = MenuItemBuilder::with_id("toggle-right", "Toggle Right Panel")
        .accelerator("CmdOrCtrl+Alt+B")
        .build(app)?;
    let theme_auto = MenuItemBuilder::with_id("theme:auto", "Auto").build(app)?;
    let theme_warm_light = MenuItemBuilder::with_id("theme:warm-light", "Warm Light").build(app)?;
    let theme_warm_dim = MenuItemBuilder::with_id("theme:warm-dim", "Warm Dim").build(app)?;
    let theme_near_black =
        MenuItemBuilder::with_id("theme:warm-near-black", "Warm Near-Black").build(app)?;
    let theme_menu = SubmenuBuilder::new(app, "Theme")
        .item(&theme_auto)
        .item(&theme_warm_light)
        .item(&theme_warm_dim)
        .item(&theme_near_black)
        .build()?;
    // ⌥Z is VS Code's word-wrap toggle, on every platform it ships — including Windows,
    // where it is bound here too. The AltGr hazard `replace` documents is specifically
    // Ctrl+Alt (which is what AltGr synthesizes); a PLAIN Alt accelerator carries no
    // Ctrl and so cannot be confused with one, which is why VS Code itself is happy to
    // use Alt+Z on a Hungarian layout. Same reasoning as `save_all` above.
    let word_wrap = MenuItemBuilder::with_id("toggle-word-wrap", "Toggle Word Wrap")
        .accelerator("Alt+Z")
        .build(app)?;
    let trim_on_save =
        MenuItemBuilder::with_id("toggle-trim-on-save", "Clean Whitespace on Save").build(app)?;
    let zoom_in = MenuItemBuilder::with_id("zoom-in", "Zoom In")
        .accelerator("CmdOrCtrl+=")
        .build(app)?;
    let zoom_out = MenuItemBuilder::with_id("zoom-out", "Zoom Out")
        .accelerator("CmdOrCtrl+-")
        .build(app)?;
    let zoom_reset = MenuItemBuilder::with_id("zoom-reset", "Reset Zoom")
        .accelerator("CmdOrCtrl+0")
        .build(app)?;
    let maximize_group = MenuItemBuilder::with_id("toggle-maximize", "Maximize Editor Group")
        .accelerator("CmdOrCtrl+Shift+M")
        .build(app)?;
    let toggle_diff =
        MenuItemBuilder::with_id("toggle-diff", "Toggle Diff with HEAD").build(app)?;
    let view_menu = SubmenuBuilder::new(app, "View")
        .item(&nav_back)
        .item(&nav_forward)
        .separator()
        .item(&view_now)
        .item(&view_work)
        .item(&view_docs)
        .item(&view_canvas)
        .item(&view_board)
        .item(&view_continuity)
        .separator()
        .item(&toggle_sidebar)
        .item(&toggle_right)
        .separator()
        .item(&toggle_diff)
        .separator()
        .item(&word_wrap)
        .item(&trim_on_save)
        .separator()
        .item(&zoom_in)
        .item(&zoom_out)
        .item(&zoom_reset)
        .separator()
        .item(&maximize_group)
        .separator()
        .item(&theme_menu)
        .build()?;

    // ---- Window ----
    // NOTE: on macOS these accelerators are display-only — muda maps Key::Tab to the
    // "⇥" glyph as the NSMenuItem keyEquivalent, which AppKit never matches against a
    // real Tab keypress. The working chord is App.tsx's capture-phase keydown handler;
    // the two dispatch paths are mutually exclusive (if the OS ever consumes the key
    // equivalent, the DOM never sees the keydown), so keeping both cannot double-fire.
    let next_tab = MenuItemBuilder::with_id("next-tab", "Next Tab")
        .accelerator("Ctrl+Tab")
        .build(app)?;
    let prev_tab = MenuItemBuilder::with_id("prev-tab", "Previous Tab")
        .accelerator("Ctrl+Shift+Tab")
        .build(app)?;
    let window_menu = SubmenuBuilder::new(app, "Window")
        .item(&next_tab)
        .item(&prev_tab)
        .separator()
        .minimize()
        .maximize()
        .fullscreen()
        .separator()
        .close_window()
        .build()?;

    // ---- Help ----
    let github = MenuItemBuilder::with_id("github", "Conduit on GitHub").build(app)?;
    let help_menu = SubmenuBuilder::new(app, "Help").item(&github).build()?;

    MenuBuilder::new(app)
        .item(&app_menu)
        .item(&file_menu)
        .item(&edit_menu)
        .item(&view_menu)
        .item(&window_menu)
        .item(&help_menu)
        .build()
}

/// Handle a menu selection by its item id.
///
/// `github` ("Conduit on GitHub") opens the repository natively (through `open_external`'s per-platform opener,
/// matching the app's existing no-HTTP-client ethos). `quit` kills all PTYs then exits. Every other
/// custom id is forwarded to the frontend as the `"menu"` event payload. Predefined
/// items (clipboard, hide, window ops) never reach here — the OS handles them.
pub fn on_event<R: Runtime>(app: &AppHandle<R>, id: &str) {
    match id {
        "github" => {
            // `open_external` holds the per-platform opener (open / rundll32 / xdg-open);
            // this used to call macOS `open` everywhere and did nothing on Windows or Linux.
            // Off the menu thread, since the opener is waited on.
            std::thread::spawn(|| {
                let _ = crate::open_external("https://github.com/arlofyi/conduit".to_string());
            });
        }
        "quit" => {
            // With unsaved buffers (count pushed from the frontend via `set_dirty_count`) OR an
            // actively running agent, forward quit for a confirm round-trip — the frontend calls
            // back `quit_app` on approval. A clean+idle quit exits immediately,
            // webview-independent. PTYs die before exit either way, mirroring
            // `RunEvent::ExitRequested`.
            let dirty = app.state::<DirtyGuard>().total() > 0;
            let running = crate::live_running_agent(app);
            if dirty || running {
                let target = crate::focused_label(app).unwrap_or_else(|| "main".into());
                let _ = app.emit_to(&target, "menu", "quit");
            } else {
                app.state::<Arc<PtyManager>>().kill_all();
                app.state::<Arc<crate::plugin_proc::PluginProcs>>()
                    .kill_all_now();
                crate::plugin_service::stop_all_for_quit(app);
                if let Some(m) = app.try_state::<std::sync::Arc<crate::memory::Memory>>() {
                    m.checkpoint_all();
                }
                app.exit(0);
            }
        }
        other => {
            let target = crate::focused_label(app).unwrap_or_else(|| "main".into());
            let _ = app.emit_to(&target, "menu", other);
        }
    }
}
