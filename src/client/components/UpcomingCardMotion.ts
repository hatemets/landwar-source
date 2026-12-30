import type { ReactiveController } from "lit";

const easing = "cubic-bezier(0.22, 1, 0.36, 1)";

// Lit moves the keyed cards to their new grid cells in one update. Measure
// their visible positions first, including any movement still in progress.
export class UpcomingCardMotion implements ReactiveController {
  private before = new Map<
    HTMLElement,
    { rect: DOMRect; opacity: number; width: number }
  >();
  private animations = new Map<HTMLElement, Animation>();

  constructor(private readonly host: HTMLElement) {}

  private cards() {
    return this.host.querySelectorAll<HTMLElement>("[data-upcoming-id]");
  }

  hostUpdate() {
    this.before.clear();
    if (!this.enabled()) return;
    for (const card of this.cards()) {
      const rect = card.getBoundingClientRect();
      if (!rect.width) continue;
      const style = this.animations.has(card) ? getComputedStyle(card) : null;
      this.before.set(card, {
        rect,
        opacity: style ? Number(style.opacity) : 1,
        width: style ? parseFloat(style.width) || rect.width : rect.width,
      });
    }
  }

  private enabled() {
    return (
      typeof this.host.animate === "function" &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  hostUpdated() {
    if (!this.enabled()) return;
    const cards = Array.from(this.cards());
    // Clock and player count updates must never restart an animation.
    if (
      cards.length === this.before.size &&
      Array.from(this.before.keys()).every((card, i) => card === cards[i])
    )
      return;

    const overlay = this.host.querySelector<HTMLElement>(".menu-lobby-exits");
    if (!overlay || !overlay.getClientRects().length) return;
    const origin = overlay.getBoundingClientRect();
    const removed = Array.from(this.before.keys()).filter(
      (card) => !card.isConnected,
    );

    // Batch layout reads before starting any new transforms.
    for (const card of cards) {
      if (this.before.has(card)) this.animations.get(card)?.cancel();
    }
    const targets = cards.map((card) => card.getBoundingClientRect());
    for (const card of removed) {
      const { rect, opacity, width } = this.before.get(card)!;
      const scale = rect.width / width;
      this.animations.get(card)?.cancel();
      card.removeAttribute("data-upcoming-id");
      Object.assign(card.style, {
        position: "absolute",
        left: `${rect.left - origin.left + (rect.width - width) / 2}px`,
        top: `${rect.top - origin.top + (rect.height - rect.height / scale) / 2}px`,
        width: `${width}px`,
      });
      overlay.append(card);
      this.play(
        card,
        [
          { opacity, transform: `scale(${scale})` },
          { opacity: 0, transform: `scale(${scale * 0.82})` },
        ],
        165,
        true,
      );
    }
    cards.forEach((card, i) => {
      const from = this.before.get(card);
      if (!from) {
        this.play(
          card,
          [
            { opacity: 0, transform: "scale(0.84)" },
            { opacity: 1, transform: "scale(1)" },
          ],
          300,
          false,
          removed.length ? 85 : 0,
        );
        return;
      }
      const target = targets[i];
      if (!target.width) return;
      // Preserve the visible centre and scale if a new update interrupts entry.
      const scale = from.rect.width / target.width;
      const dx =
        from.rect.left - target.left + (from.rect.width - target.width) / 2;
      const dy =
        from.rect.top - target.top + (from.rect.height - target.height) / 2;
      if (dx || dy || scale !== 1 || from.opacity !== 1) {
        this.play(
          card,
          [
            {
              opacity: from.opacity,
              transform: `translate(${dx}px, ${dy}px) scale(${scale})`,
            },
            { opacity: 1, transform: "none" },
          ],
          320,
        );
      }
    });
    this.before.clear();
  }

  private play(
    card: HTMLElement,
    frames: Keyframe[],
    duration: number,
    remove = false,
    delay = 0,
  ) {
    const animation = card.animate(frames, {
      duration,
      delay,
      fill: remove ? "both" : "backwards",
      easing: remove ? "ease-in-out" : easing,
    });
    this.animations.set(card, animation);
    animation.onfinish = animation.oncancel = () => {
      if (remove) card.remove();
      if (this.animations.get(card) === animation) this.animations.delete(card);
    };
  }

  hostDisconnected() {
    for (const animation of this.animations.values()) animation.cancel();
    this.animations.clear();
    this.before.clear();
    this.host.querySelector(".menu-lobby-exits")?.replaceChildren();
  }
}
