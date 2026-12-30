import { html, render } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UpcomingCardMotion } from "../../src/client/components/UpcomingCardMotion";

function setup(reduced = false) {
  const host = document.createElement("div");
  document.body.append(host);
  const motion = new UpcomingCardMotion(host);
  const animate = vi.fn(() => ({
    cancel: vi.fn(),
    onfinish: null as (() => void) | null,
  }));
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    value: animate,
  });
  const box = (x: number) => new DOMRect(x, 0, 300, 168);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return box(
        this.hasAttribute("data-upcoming-id") && this.previousElementSibling
          ? 312
          : 0,
      );
    },
  );
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
    box(0),
  ] as unknown as DOMRectList);
  function update(ids: string[], count = 1) {
    motion.hostUpdate();
    render(
      html`<div>
          ${repeat(
            ids,
            (id) => id,
            (id) => html`<div data-upcoming-id=${id}>${count}</div>`,
          )}
        </div>
        <div class="menu-lobby-exits" inert></div>`,
      host,
    );
    motion.hostUpdated();
  }
  return { host, motion, update, animate };
}

describe("Upcoming card motion", () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
  });

  it("scales new cards, skips count changes and moves the surviving keyed card", () => {
    const { host, update, animate } = setup();
    update(["one", "two"]);
    expect(animate).toHaveBeenCalledTimes(2);
    const second = host.querySelector('[data-upcoming-id="two"]');
    update(["one", "two"], 5);
    expect(animate).toHaveBeenCalledTimes(2);
    expect(second?.textContent).toBe("5");
    animate.mockClear();
    update(["two", "three"]);
    expect(host.querySelector("[data-upcoming-id]")).toBe(second);
    expect(animate).toHaveBeenCalledTimes(3);
    const frames = JSON.stringify(animate.mock.calls);
    expect(frames).toContain("translate(312px, 0px)");
    expect(frames).toContain("scale(0.82)");
    expect(frames).toContain("scale(0.84)");
    const exits = host.querySelector(".menu-lobby-exits")!;
    expect(exits.children).toHaveLength(1);
    expect(exits.querySelector("[data-upcoming-id]")).toBeNull();
    animate.mock.results[0].value.onfinish();
    expect(exits.children).toHaveLength(0);
  });

  it("removes all departing cards when disconnected", () => {
    const { host, motion, update } = setup();
    update(["one"]);
    update([]);
    expect(host.querySelector(".menu-lobby-exits")!.children).toHaveLength(1);
    motion.hostDisconnected();
    expect(host.querySelector(".menu-lobby-exits")!.children).toHaveLength(0);
  });

  it("respects reduced motion", () => {
    const { update, animate } = setup(true);
    update(["one", "two"]);
    update(["two"]);
    expect(animate).not.toHaveBeenCalled();
  });
});
