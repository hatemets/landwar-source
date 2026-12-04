# Design

Kleopolis is a minimalist real-time strategy game built around precision,
clarity and competitive depth. Every element on screen has a purpose.

## Product principles

| Principle             | In practice                                                           |
| --------------------- | --------------------------------------------------------------------- |
| Minimalism            | No unnecessary overlays, popups, currencies, animations or clutter    |
| Determinism           | Combat and economy follow transparent, testable rules                 |
| Precision             | Commands do exactly what the player expects, with clear feedback      |
| Competitive integrity | Consistent tick simulation, fair matchmaking, minimal randomness      |
| Performance           | Fast loading, fluid map rendering, responsive controls at high counts |

We do not prioritise battle passes, many game modes, cosmetic economies or
progression systems. A mechanic stays only if it adds strategic depth worth
its complexity. The bar: easy to learn, hard to master, never confusing
because of the software.

## Design system

Kleopolis takes its visual cues from a competitive atlas. Use actual game
maps for previews and artwork. Carry the graphite, ivory and amber palette
from the lobby into the match controls and results. Keep geography and owner
colors legible at every zoom level.

### Type and color

| Role                     | Value                                                                        |
| ------------------------ | ---------------------------------------------------------------------------- |
| Background               | Graphite `#191b1d`                                                           |
| Panel                    | Graphite `#24272a`                                                           |
| Raised control           | Graphite `#303336`                                                           |
| Primary text             | Ivory `#f2eee5`                                                              |
| Primary action and focus | Amber `#e4b46a`, with graphite text on the filled action                     |
| Typeface                 | Inter for controls and data. Use larger, heavier Inter for display headings. |

The shared palette lives in `src/client/styles.css`. The menu and in-game
controls use role-based tokens for surfaces, controls and status.

### Screen priorities

- Home gives Play the strongest emphasis. Practice and joining by code are
  visible secondary actions. Match previews use game maps.
- The lobby keeps the mode, player count and start state near the join action.
- During a match, group resource readings and keep context-specific actions
  near the map. Show feedback when a mode or action changes.
- Results leave the live map visible. Keep match data concise and make
  Spectate the primary action during an active match after elimination.
- Use sentence case, tabular figures and a visible keyboard focus outline.
  Pair status colors with a label or icon. Aim for at least 4.5:1 contrast for
  standard-size text against its surface.

## In-game rendering

- Territory fills and borders follow smooth curves through the tile grid
  when zoomed in (`shaders/shared/smooth-owner.glsl`, toggled by
  `mapOverlay.smoothEdges`). Far out they fall back to whole tiles.
- Terrain uses a muted palette (`terrain.*` in `render-settings.json`) so
  player colours carry the information.
