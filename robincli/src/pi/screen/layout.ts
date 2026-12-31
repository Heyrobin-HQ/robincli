/** Puts Pi's live parts into our layout. */
import { BashExecutionComponent } from "@earendil-works/pi-coding-agent";
import { type Component, Container, isViewportTUI, ScrollView, Spacer, type TUI, VStack } from "@earendil-works/pi-tui";
import { frame, touchUp } from "./frame.ts";
import { Home } from "./home.ts";
import type { Look } from "./look.ts";
import { openChats } from "./open-chats.ts";
import { openLink } from "./open.ts";
import { INDENT } from "./sheet.ts";
import { plain } from "./text.ts";
import { Block, Transcript } from "./transcript.ts";
import { jumpRow } from "./view.ts";

const OPEN_CHATS = Symbol("robin-open-chats");

/**
 * Uses pi-tui's own `setLayoutRoot`. Pi mounts seven parts in a fixed order. When that shape changes this returns undefined
 * and Pi's stock layout stays.
 */
export function mountScreen(tui: TUI, look: Look): Transcript | undefined {
  const existing = tui.children.findIndex((child) => OPEN_CHATS in child);
  if (existing >= 0) tui.children.splice(existing, 1);
  const [document, pending, , above, editor, below, footer] = tui.children;
  if (tui.children.length !== 7 || !(document instanceof Container) || !(pending instanceof Container) || !above || !editor || !(below instanceof Container) || !footer) return undefined;
  const slot = document.children.length - 1;
  const chat = document.children[slot];
  if (!(chat instanceof Container)) return undefined;
  // Swapped inside Pi's document, so the text printed on exit has our look too.
  const transcript = new Transcript(chat instanceof Transcript ? chat.chat : chat, look);
  document.children[slot] = transcript;

  look.isHome = () => !look.leaving && transcript.isEmpty;
  const showsHome = () => look.isHome() || look.choosing;
  const inChat = () => !showsHome();
  const column = frame(tui, look, (width) => below.render(width).length);
  look.runsShell = () => [...chat.children.slice(-12), ...pending.children].some((child) => child instanceof BashExecutionComponent && child["status"] === "running");
  if (!isViewportTUI(tui)) {
    tui.children.splice(3, 0, Object.assign(openChats(look, () => look.openChats()), { [OPEN_CHATS]: true }));
    return transcript;
  }
  // Pi would open whatever a link leads to, and start it when it is a program. Its scroll pill overlaps the chat.
  Object.assign(tui, { openUrl: (url: string) => openLink(look, url), scrollToEndIndicator: undefined });

  // While the agent works Pi shows `!` output in `pending`, next to its own list of waiting messages. We draw that list.
  const running = new WeakMap<Component, Block>();
  const shellOutput: Component = {
    invalidate: () => pending.invalidate(),
    render: (room) =>
      pending.children.filter((child) => child instanceof BashExecutionComponent).flatMap((child) => {
        let block = running.get(child);
        if (!block) running.set(child, (block = new Block(child, look)));
        block.setLead(1);
        return block.prepare(room) === "none" ? [] : block.render();
      }),
  };
  // Pi keeps a blank row here for the widgets of extensions. Without a widget it is no row at all.
  const widgets: Component = {
    invalidate: () => above.invalidate(),
    render(room) {
      // Pi's own words stand two columns in, and ours where the text in the composer begins.
      const rows = above.render(room - (INDENT - 2) * 2);
      return rows.some((row) => plain(row) !== "") ? rows.map((row) => " ".repeat(INDENT - 2) + row) : [];
    },
    handleMouse(event) {
      return above.handleMouse?.({ ...event, x: Math.max(0, event.x - (INDENT - 2)), width: Math.max(1, event.width - (INDENT - 2) * 2) });
    },
  };
  const scroll = new ScrollView(document, { follow: "end", primary: true, scrollbar: "auto", scrollbarTrackStyle: () => " ", scrollbarThumbStyle: () => look.paint.fg("muted", "▕", "page") });
  transcript.grown = (rows) => {
    if (!scroll.isFollowingEnd) scroll["currentScrollTop"] += rows;
  };
  // Pi preserves a scroll anchor across resizes, even when the last line is already in view.
  // Omit the jump row when removing that row would itself reveal the rest of the chat.
  let [jumpHeight, isJumpDrawn] = [0, false];
  const showsJump = () => inChat() && !look.leaving && !scroll.isFollowingEnd &&
    scroll.scrollTop + scroll.viewportHeight + jumpHeight < scroll["contentHeight"];
  const jump = jumpRow(look, scroll);
  // The row with the bird's feet is always directly above the box. A question may take the whole box away.
  const besideBird = () => !look.question;
  const ownRow = () => showsJump() && !besideBird();
  look.jumpBesideBird = () => showsJump() && besideBird() ? jump : undefined;
  const update = scroll.updateLayout.bind(scroll);
  scroll.updateLayout = (contentHeight, viewportHeight, requestRender) => {
    const before = showsJump();
    update(contentHeight, viewportHeight, requestRender);
    jumpHeight = Number(before && !besideBird());
    // After a scroll alone Pi takes the box from the frame before, and this row is a part of it.
    if (showsJump() !== isJumpDrawn) {
      isJumpDrawn = !isJumpDrawn;
      tui.requestRender();
    }
  };
  const dock = new VStack([
    { component: shellOutput, shrink: 1, minSize: 0 },
    { component: widgets, shrink: 1, minSize: 0, visible: inChat },
    { component: jump, shrink: 0, visible: ownRow },
    // The composer has shared out the rows already.
    { component: editor, shrink: 0 },
    { component: below, shrink: 0 },
    { component: footer, shrink: 0 },
  ]);
  tui.setLayoutRoot(
    new VStack([
      { component: column(openChats(look, () => look.openChats())), shrink: 0, visible: () => !look.leaving && look.openChats().length > 1 },
      { component: new Home(look), visible: showsHome, basis: 0, grow: 1, shrink: 1, minSize: 0 },
      { component: column(scroll), basis: 0, grow: 1, shrink: 1, minSize: 1, visible: inChat },
      { component: column(dock), shrink: 1, minSize: 1 },
      { component: new Spacer(1), shrink: 0 },
    ]),
  );
  touchUp(tui, look, () => (inChat() ? look.dock().row - look.aboveRows - (ownRow() ? 1 : 0) - 1 : undefined));
  return transcript;
}
