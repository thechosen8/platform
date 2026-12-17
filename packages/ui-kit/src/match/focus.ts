// Moving the keyboard focus when a control replaces the one that was pressed. A button that removes
// itself (a question that opens in its place, an answer that closes the question) would leave the
// focus on the page's body, and a keyboard or screen-reader user at the top of the page (spec FR-030).

/** The part of an element this needs. */
export interface Focusable {
  focus(options?: { preventScroll?: boolean }): void;
}

/**
 * A Svelte action: gives the element the focus when it is put on the page, if `when` holds then.
 * `when` is false for an element that is simply there from the start, so a page never takes the focus
 * by loading.
 */
export function takeFocus(node: Focusable, when: boolean = true): void {
  if (when) node.focus();
}
