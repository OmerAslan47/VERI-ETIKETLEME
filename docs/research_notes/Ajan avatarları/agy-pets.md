# Desktop-Pet Agent Avatars — Research Notes

Research for five small pixel-art SVG+CSS agent characters roaming along the bottom of an offline Electron + React desktop app. Strictly limited to 8 official docs / primary source-code sources.

## Sources (8)
1. vscode-pets source: https://github.com/tonybaloney/vscode-pets
2. Shimeji-ee source: https://github.com/gil/shimeji-ee
3. oneko source: https://github.com/tie/oneko
4. W3C WCAG 2.2 Recommendation: https://www.w3.org/TR/WCAG22/
5. MDN `prefers-reduced-motion`: https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion
6. web.dev — Why are some animations slow?: https://web.dev/articles/animations-overview
7. Chrome for Developers — Heavy throttling of chained JS timers (Chrome 88): https://developer.chrome.com/blog/timer-throttling-in-chrome-88
8. RPG Maker MV Official Help — Show Balloon Icon: https://rpgmakerofficial.com/product/MV_Help/page/01_10_07.html

---

## 1. vscode-pets State Machine & Architecture

- **18 states (`src/panel/states.ts`, `States` enum):** `sit-idle`, `walk-right`, `walk-left`, `run-right`, `run-left`, `lie`, `wall-hang-left`, `wall-dig-left`, `wall-nap`, `climb-wall-left`, `jump-down-left`, `land`, `swipe`, `idle-with-ball`, `chase`, `chase-friend`, `stand-right`, `stand-left` — https://github.com/tonybaloney/vscode-pets
- **Next-state selection (`src/panel/basepettype.ts`, `src/panel/pets/cat.ts`):** Each species defines a `sequence` tree mapping each `state` to a `possibleNextStates: States[]` list; `chooseNextState()` picks uniformly at random via `Math.floor(Math.random() * possibleNextStates.length)` (no numeric weight table) — https://github.com/tonybaloney/vscode-pets
- **State durations (`src/panel/states.ts`):** Timed states count ticks via `idleCounter > holdTime`: `sitIdle`, `lie`, `wallHangLeft`, `wallNap` = `50` ticks (~5 s); `wallDigLeft`, `standRight`, `standLeft`, `walkRight`, `walkLeft` = `60` ticks (~6 s, walks also end on hitting `0` or `Math.floor(window.innerWidth * 0.95) - pet.width`); `runRight`, `runLeft` = `130` ticks (~13 s); `idleWithBall` = `30` ticks (~3 s); `swipe` = `15` ticks (~1.5 s); `land` = `10` ticks (~1 s); `climbWallLeft` ends at `bottom >= climbHeight` (`100` px) and `jumpDownLeft` ends at `bottom <= floor` — https://github.com/tonybaloney/vscode-pets
- **Pet-to-pet interaction (`src/panel/pets.ts`, `src/panel/basepettype.ts`, `src/panel/states.ts`):** Every tick `allPets.seekNewFriends()` pairs two friendless grounded pets when their horizontal bounds overlap (`potentialFriend.left > lonelyPet.left && potentialFriend.left < lonelyPet.left + lonelyPet.width`), sets `_friend`, and shows a `❤️` speech bubble for `2000 ms`; when a pet's friend has `isPlaying === true` (`runRight` or `runLeft`), `nextFrame()` switches the grounded pet into `States.chaseFriend` (running toward `friend.left` at `pet.speed`) until the friend stops playing — https://github.com/tonybaloney/vscode-pets
- **User interaction — hover swipe & ball throw (`src/panel/main.ts`, `src/panel/ball.ts`, `src/panel/basepettype.ts`):** Hovering (`mouseover`, not `click`) a pet's `<div class="collision">` triggers `pet.swipe()` (saves previous state in `holdState`, plays `swipe` for 15 ticks, shows `👋` bubble for `3000 ms`, then restores `holdState`); throwing a ball (command `throw-ball` or mouse drag-release via `window.onmousedown`/`onmouseup`) simulates a bouncing ball on `<canvas id="ballCanvas">` (`gravity = 0.6`, `damping = 0.9`, `traction = 0.8`) and sends all grounded moving pets (`canChase`) into `States.chase` until one reaches within `15 px` of the ball near floor height — https://github.com/tonybaloney/vscode-pets
- **Rendering, loop & speeds (`src/extension/extension.ts`, `src/panel/basepettype.ts`, `src/panel/ball.ts`, `src/common/types.ts`):** Pet frame animations are pre-baked 8 FPS animated GIFs (`${petRoot}_${face}_8fps.gif`) swapped on an `<img>` element; position mutates CSS `left`/`bottom` directly on a `100 ms` `setInterval` driven from the extension host (gated on panel visibility), while CSS `transform: scaleX(±1)` only flips facing; only the bouncing ball uses `requestAnimationFrame` (throttled to `1000 / 24` ms ≈ 24 FPS); `PetSpeed` values are `still = 0`, `verySlow = 1`, `slow = 2`, `normal = 3`, `fast = 4`, `veryFast = 5` px/tick, randomized per pet to `0.7×–1.3×`, with `walk` `speedMultiplier = 1`, `run` `speedMultiplier = 1.6`, `climbSpeed = 1`, `fallSpeed = 5` — https://github.com/tonybaloney/vscode-pets

---

## 2. Classic Desktop Pets (Shimeji-ee & oneko)

- **Shimeji-ee behavior list (`conf/behaviors.xml`):** 55 named behaviors covering floor motion (`WalkAlongWorkAreaFloor`, `RunAlongWorkAreaFloor`, `CrawlAlongWorkAreaFloor`, `SitDown`, `SitWhileDanglingLegs`, `LieDown`, `StandUp`), edges/walls/ceilings (`GrabWorkAreaBottomLeftWall`/`RightWall`, `HoldOntoWall`, `ClimbHalfwayAlongWall`, `ClimbAlongWall`, `HoldOntoCeiling`, `ClimbAlongCeiling`, `Fall`, `FallFromWall`, `FallFromCeiling`, `JumpFromLeftWall`/`RightWall`), cursor/dragging (`ChaseMouse`, `SitAndFaceMouse`, `SitAndSpinHead`, `Dragged`, `Thrown`), cloning (`SplitIntoTwo`, `PullUpShimeji`, `Divided`), and active-window edge/throw actions (`WalkAlongIECeiling`, `SitOnTheLeftEdgeOfIE`/`RightEdgeOfIE`, `ClimbIEWall`, `ClimbIEBottom`, `ThrowIEFromLeft`/`Right`) — https://github.com/gil/shimeji-ee
- **Shimeji-ee staying out of the user's way (`src/com/group_finity/mascot/Main.java`, `Mascot.java`, `src_win/.../WindowsTranslucentWindow.java`):** Restricts movement to screen work-area and window edges (`WorkAreaFloor`, walls, ceiling, IE borders); renders via Win32 `WS_EX_LAYERED` + `UpdateLayeredWindow` (`ULW_ALPHA`, `AC_SRC_ALPHA`) so transparent pixels outside the sprite pass clicks through while the sprite itself accepts drag/right-click; provides tray & right-click controls for `Dismiss`, `DismissOthers` / `ReduceToOne`, `DismissAll`, `RestoreWindows`, and `AllowedBehaviours` checkboxes (`BreedingCloning`, `ThrowingWindows`, `SoundEffects`) — https://github.com/gil/shimeji-ee
- **oneko state machine (`oneko.h`, `oneko.c`):** 18 states (`NEKO_STOP`, `NEKO_JARE` wash face, `NEKO_KAKI` scratch head, `NEKO_AKUBI` yawn, `NEKO_SLEEP`, `NEKO_AWAKE`, 8 directional moves `U/D/L/R/UL/UR/DL/DR_MOVE`, and 4 edge-clawing states `U/D/L/R_TOGI`); fixed tick durations (`STOP=4`, `JARE=10`, `KAKI=4`, `AKUBI=6`, `AWAKE=3`, `TOGI=10`); default animation interval `125000 µs` (8 FPS) and step speeds (`neko = 13`, `tora = 16`, `dog = 10` px on a `32×32` sprite) — https://github.com/tie/oneko
- **oneko avoiding obstruction (`oneko.c`):** Uses X11 SHAPE extension (`XShapeCombineMask(..., ShapeBounding, ...)`, disableable via `-noshape`) so the window is tightly clipped to the 32×32 sprite silhouette instead of an opaque rectangle, stops and sleeps once it catches the pointer, and can target a specific window instead of the pointer — https://github.com/tie/oneko

---

## 3. Accessibility for Always-Moving Decoration

- **WCAG 2.2 SC 2.2.2 Pause, Stop, Hide (Level A):** Any moving, blinking, or scrolling content that (1) starts automatically, (2) lasts more than five seconds, and (3) is presented in parallel with other content must provide a user mechanism to pause, stop, or hide it unless movement is essential; Note 2 enforces Non-Interference across the entire page even for purely decorative content — https://www.w3.org/TR/WCAG22/
- **WCAG 2.2 SC 2.3.3 Animation from Interactions (Level AAA):** Motion animation triggered by user interaction (e.g., hover/click reactions or ball throws) must be disableable unless essential to functionality or conveyed information — https://www.w3.org/TR/WCAG22/
- **MDN `prefers-reduced-motion`:** Media feature (`no-preference` vs `reduce`; `@media (prefers-reduced-motion)` matches `reduce`) detects the OS accessibility setting (e.g., Windows "Show animations") signaling the user wants motion removed, reduced, or replaced (important for vestibular motion disorders, especially scaling/panning) — https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion
- **Required app controls (implication of SC 2.2.2 + SC 2.3.3 + `prefers-reduced-motion`):** Because roaming agents auto-start and run >5 s alongside main UI, the app must provide an explicit pause/stop/hide control (to satisfy Level A SC 2.2.2) AND automatically honor `@media (prefers-reduced-motion: reduce)` / `matchMedia` by disabling or replacing continuous motion and interaction animations with static or subtle opacity cues — https://www.w3.org/TR/WCAG22/ , https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion

---

## 4. Animation Performance in Chromium

- **Why `transform` and `opacity` run on the compositor:** Chromium's sequential rendering pipeline is `Style → Layout → Paint → Composite` (target budget `16.7 ms` per frame for 60 FPS); animating layout (`left`, `top`, `width`, `height`) re-runs Layout + Paint + Composite on the main thread, whereas animating `transform` and `opacity` on a promoted layer skips Layout and Paint and executes on the separate compositor thread / GPU (uninterrupted by main-thread JS work), though excessive layer promotion consumes GPU memory and upload bandwidth — https://web.dev/articles/animations-overview
- **CSS animations/transitions vs `requestAnimationFrame` for long-running idle motion:** CSS animations and Web Animations API (WAAPI) share `requestAnimationFrame`'s refresh-rate sync and hidden-page pause, while additionally letting Chromium automatically offload declarative `transform`/`opacity` animations to the compositor thread without per-frame JS execution; for low-framerate state updates (e.g. sprite/state ticks), Chrome recommends combining timers with `requestAnimationFrame` rather than spinning a 60 FPS JS loop — https://web.dev/articles/animations-overview , https://developer.chrome.com/blog/timer-throttling-in-chrome-88
- **Background/hidden tab and window throttling:** In Chromium (Chrome 88+), `requestAnimationFrame` waits until the page is visible (0 CPU while hidden); JS timers (`setTimeout`/`setInterval`) on hidden pages are throttled to once per second, and intensively throttled to once per minute after the page is hidden >5 minutes, timer chain count ≥5, silent ≥30 s, and no active WebRTC — https://developer.chrome.com/blog/timer-throttling-in-chrome-88

---

## 5. Emotion in Tiny Pixel Characters

- **RPG-style emotion balloon icons (`Show Balloon Icon`):** RPG Maker MV's built-in event command displays animated emotion balloons directly above characters/events with 10 default icon types (explicitly citing `"!"` for surprise and a light bulb for a good idea) plus user-customizable balloon icons — https://rpgmakerofficial.com/product/MV_Help/page/01_10_07.html
- **Squash-and-stretch for jumps:** Principle #1 of the 12 animation principles (Frank Thomas & Ollie Johnston, *The Illusion of Life: Disney Animation*, 1981): crouch/squash in anticipation before takeoff, stretch vertically (narrowing horizontally to preserve constant volume) during ascent/fall, and squash on landing before recovering — expressible in pure CSS via `transform: scaleX(...) scaleY(...)` with `transform-origin: bottom center` (see unverified note below for primary print source).

---

## Claims Could Not Verify (from Official Docs / Primary Source Within 8-Source Limit)

- **Exact official list of all 10 RPG Maker balloon icon names** (`Exclamation`, `Question`, `Music Note`, `Heart`, `Anger`, `Sweat`, `Frustration`/cobweb, `Silence`/ellipses, `Light Bulb`, `Zzz`): Official RPG Maker MV Help (`01_10_07.html`) verifies "10 types of icons" and explicitly names `"!"` and light bulb, but does not list the other 8 labels verbatim on that page (the full 10-name list comes from the editor UI / community wikis).
- **Squash-and-stretch primary text:** Originated in print (*The Illusion of Life: Disney Animation*, 1981); no official online specification or source code exists to cite within the 8-source official-docs/source-code cap.
- **Full pointer click-through (`ShapeInput` / `-noclick`) in `oneko`:** Upstream `tie/oneko` (`oneko.c`) only applies `XShapeCombineMask(..., ShapeBounding, ...)` (visual silhouette); true click-through via X11 `ShapeInput` (`-noclick`) exists only in downstream forks/patches (e.g. `oneko-1.3`), not verified in upstream `tie/oneko` source.
- **Shimeji-ee `WS_EX_TRANSPARENT` full click-through:** `WindowsTranslucentWindow.java` sets `WS_EX_LAYERED` + `UpdateLayeredWindow` (`ULW_ALPHA`), not `WS_EX_TRANSPARENT`; transparent pixels pass clicks through on Windows while opaque mascot pixels intentionally remain clickable for dragging and context menus.
