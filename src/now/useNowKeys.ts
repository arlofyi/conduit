import { useEffect, type RefObject } from "react";
import { useStore } from "../store";
import { isEditableTarget } from "../keyboardGuards";
import { nowKeyAction, stepIndex } from "../nowList";

const CARD = "[data-now-card]";

/**
 * The Now page's keys. What a key means is `nowKeyAction` (pure, tested); this finds the
 * card and presses the control the key stands for, so a key can never do something its
 * button cannot. It listens on the window in the bubble phase with no modifier, so every
 * app-wide shortcut (all of which carry one) and every field keeps its own keys.
 */
export function useNowKeys(root: RefObject<HTMLElement | null>, peekOpen: boolean): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const page = root.current;
      if (!page || e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const inPage = !!target && page.contains(target);
      const card = inPage ? target!.closest<HTMLElement>(CARD) : null;
      const typing = isEditableTarget(target) || !!target?.closest?.("[role=menu]");

      // Escape in a card's field leaves the field for the card.
      if (e.key === "Escape" && typing && card && !peekOpen) {
        e.preventDefault();
        return card.focus();
      }

      const st = useStore.getState();
      const covered =
        peekOpen ||
        st.showSettings ||
        st.welcomedAt === null ||
        // Focus somewhere that is not this page (a dialog, the sidebar) is not ours.
        (!inPage && target !== document.body);
      const action = nowKeyAction(e, {
        typing,
        covered,
        onCard: !!card && target === card,
        onControl: !!card && target !== card,
      });
      if (!action) return;

      if (action.type === "move") {
        const cards = [...page.querySelectorAll<HTMLElement>(CARD)];
        const next = cards[stepIndex(card ? cards.indexOf(card) : -1, action.step, cards.length)];
        if (!next) return;
        e.preventDefault();
        next.focus();
        next.scrollIntoView({ block: "nearest" });
        return;
      }
      if (!card) return;
      const press = (selector: string, nth = 0) => {
        const el = card.querySelectorAll<HTMLElement>(selector)[nth];
        if (!el) return false;
        e.preventDefault();
        el.click();
        return true;
      };
      switch (action.type) {
        case "open":
          return void press('[data-now-action="open"]');
        case "peek":
          return void press('[data-now-action="peek"]');
        case "seen":
          return void press('[data-now-action="seen"]');
        case "answer":
          // The nth option of a held question on this card; nothing on any other card.
          return void press(".ask-card-opt", action.index);
        case "reply": {
          const field = card.querySelector<HTMLElement>("[data-now-reply]");
          if (field) {
            e.preventDefault();
            return field.focus();
          }
          // A row that keeps its reply box closed opens it; the box takes focus itself.
          return void press('[data-now-action="reply"]');
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [root, peekOpen]);
}
