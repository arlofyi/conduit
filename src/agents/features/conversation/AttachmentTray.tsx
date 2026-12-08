import { CloseIcon } from '@agents/components/Icons';
import { ImageIcon } from '@agents/components/RoomsIcons';
import { cn } from '@agents/lib/cn';
import type { ImageAttachments } from "./useImageAttachments";

/**
 * The pictures attached to a message, above its text. The tray opens as the
 * first picture lands and closes behind the last one to leave. Each picture
 * pops in, lifts under the pointer, and shrinks away when removed.
 */
export function AttachmentTray({ images }: { images: ImageAttachments }) {
  const open = images.items.length > 0;

  return (
    // Animating a grid row from 0fr to 1fr is how a box of unknown height is opened smoothly.
    <div
      className={cn("tw:grid tw:transition-[grid-template-rows,margin] tw:duration-200 tw:ease-settle",
        open ? "tw:mb-2 tw:grid-rows-[1fr]" : "tw:grid-rows-[0fr]",
      )}
    >
      {/* The padding gives the remove buttons, which overhang their pictures, room inside the clipped row. */}
      <ul aria-label="Pictures to send" className="tw:-m-2 tw:flex tw:min-h-0 tw:flex-wrap tw:gap-2 tw:overflow-hidden tw:p-2">
        {images.items.map((image) => (
          <li
            key={image.id}
            className={cn("tw:group tw:relative tw:size-16 tw:shrink-0", image.leaving ? "tw:animate-pop-out" : "tw:animate-pop-in")}
          >
            <img
              src={image.previewUrl}
              alt={image.file.name || "Pasted picture"}
              draggable={false}
              className="tw:size-16 tw:rounded-control tw:border tw:border-line tw:object-cover tw:transition-[transform,box-shadow,border-color] tw:duration-200 tw:ease-settle tw:group-hover:-translate-y-0.5 tw:group-hover:scale-[1.04] tw:group-hover:border-accent-line tw:group-hover:shadow-menu"
            />
            <button
              type="button"
              onClick={() => images.remove(image.id)}
              aria-label={`Remove ${image.file.name || "picture"}`}
              className="tw:absolute tw:-right-1.5 tw:-top-1.5 tw:flex tw:size-[18px] tw:scale-50 tw:cursor-pointer tw:items-center tw:justify-center tw:rounded-full tw:border tw:border-line tw:bg-panel tw:text-mid tw:opacity-0 tw:transition-[opacity,scale,color,border-color] tw:duration-150 tw:ease-settle tw:hover:border-bad/60 tw:hover:text-bad tw:focus-visible:scale-100 tw:focus-visible:opacity-100 tw:active:scale-90 tw:group-hover:scale-100 tw:group-hover:opacity-100"
            >
              <CloseIcon size={9} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Covers the composer while pictures are held over it, to say that letting go here attaches them. */
export function DropHint() {
  return (
    <div
      aria-hidden
      className="tw:pointer-events-none tw:absolute tw:inset-0 tw:z-10 tw:flex tw:animate-rise-in tw:items-center tw:justify-center tw:gap-2 tw:rounded-composer tw:border tw:border-dashed tw:border-accent tw:bg-panel/85 tw:text-ui tw:font-medium tw:text-accent tw:backdrop-blur-[2px]"
    >
      <ImageIcon className="tw:animate-bob" />
      Drop pictures to attach
    </div>
  );
}
