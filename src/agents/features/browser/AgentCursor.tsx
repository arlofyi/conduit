import type { AgentPointer } from "@agents/api/browserLive";

/**
 * An agent's pointer over the page: an arrow in the app's accent with a
 * light edge, and beside it a word for what it is doing. It glides to each
 * place it is sent, so the eye can follow where the agent is about to act.
 */
export function AgentCursor({ pointer, scale }: { pointer: AgentPointer; scale: number }) {
  return (
    <div
      aria-hidden
      className="tw:pointer-events-none tw:absolute tw:left-0 tw:top-0 tw:z-10 tw:transition-transform tw:duration-[420ms] tw:ease-settle"
      style={{ transform: `translate(${pointer.x * scale}px, ${pointer.y * scale}px)` }}
    >
      <svg width="24" height="24" viewBox="0 0 20 20" className="tw:drop-shadow-[0_1px_2px_rgb(0_0_0/0.45)]">
        <path d="M2.500 2.500l14 5.600-5.900 2.400-2.400 5.900z" fill="var(--accent)" stroke="#f4ede6" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
      <span
        key={pointer.action}
        className="tw:absolute tw:left-5 tw:top-6 tw:animate-pop-in tw:whitespace-nowrap tw:rounded-full tw:bg-accent tw:px-2.5 tw:py-[3px] tw:text-label tw:font-medium tw:text-[#f4ede6] tw:shadow-menu"
      >
        {pointer.action}
      </span>
    </div>
  );
}
