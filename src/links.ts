// Where Conduit lives on the web. One place, so the About page, the update notice and
// the Help menu (src-tauri/src/menu.rs keeps its own copy; a test compares them) cannot
// name different repositories. The repository moved from uziiuzair/conduit; the old
// address still redirects, but a link the app shows should name where it really goes.
export const REPO_SLUG = "arlofyi/conduit";
export const REPO_URL = `https://github.com/${REPO_SLUG}`;
export const REPO_RELEASES_LATEST = `${REPO_URL}/releases/latest`;
