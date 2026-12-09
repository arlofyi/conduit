import { Button } from "../components/ui";
import { TerminalIcon } from "../components/Icons";
import { useVisibleProjects } from "../hooks/useVisibleProjects";
import { projectToOffer } from "../homeOffer";
import { useStore } from "../store";

/**
 * Route `/`: no project open. A launch lands here when nothing is remembered (see
 * `initialRoute`), and so does closing the last project, so it says what there is to do
 * and has a button for each: open the project you were last in, go to Now, add a project.
 */
export function HomePage() {
  const projects = useVisibleProjects();
  const loaded = useStore((s) => s.stateLoaded);
  const lastProjectId = useStore((s) => s.lastProjectId);
  const selectProject = useStore((s) => s.selectProject);
  const openGlobalView = useStore((s) => s.openGlobalView);
  const offer = projectToOffer(lastProjectId, projects);

  // The folder picker belongs to the sidebar (it also owns the dedupe by path), so it is
  // asked for by name and the sidebar has to be on screen to answer.
  const addProject = () => {
    const st = useStore.getState();
    if (st.sidebarCollapsed) st.toggleSidebar();
    st.sendCommand({ kind: "add-project" });
  };

  const none = projects.length === 0;

  return (
    <div className="center">
      <div className="workspace">
        <div className="empty-state">
          <TerminalIcon size={40} className="big-icon" />
          <div className="title">{none ? "No project yet" : "Nothing open"}</div>
          <div className="sub">
            {/* Nothing is said about projects until the store has loaded: "no project
                yet" for the half second before they arrive would be untrue. */}
            {!loaded
              ? "Loading your projects."
              : none
                ? "A project is a folder with your code in it. Add one, then start a session in it."
                : "Pick a project or a session in the sidebar. Now lists what is waiting on you and what is running."}
          </div>
          {loaded && (
            <div className="empty-state-actions">
              {offer && (
                <Button variant="primary" size="md" onClick={() => selectProject(offer.id)}>
                  Open {offer.name}
                </Button>
              )}
              <Button
                variant={none ? "primary" : "secondary"}
                size="md"
                onClick={addProject}
              >
                Add a project
              </Button>
              <Button variant="secondary" size="md" onClick={() => openGlobalView("now")}>
                Go to Now
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
