// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // The sudo helper and client are this same binary, run with a flag (Linux only).
    if let Some(code) = conduit_tauri_lib::sudo_entry() {
        std::process::exit(code);
    }
    // Memory's text-extraction child (memory stage 6).
    if let Some(code) = conduit_tauri_lib::extract_text_entry() {
        std::process::exit(code);
    }
    conduit_tauri_lib::run()
}
