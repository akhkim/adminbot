import { html, nothing, type TemplateResult } from "lit";

/**
 * One row of plain-verb tabs that shows a busy page one part at a time.
 *
 * Shared so every page that splits itself looks and behaves the same: the same tab bar
 * (`.page-tabs`), the same count pill, the same phone wrapping, the same address. A member who has
 * learned it on one page already knows it on the next.
 *
 * The chosen part lives in the address (`#research`), so a link can point at one and a reload keeps
 * it. Each page holds its own choice in a module variable, cleared by its session reset, and asks
 * here only for the drawing and the reading of the address.
 */
export type PageView<Id extends string> = {
  id: Id;
  label: string;
  /** Things waiting there (blank fields, open asks). Zero or absent draws no pill. */
  count?: number;
};

/**
 * The view the address names, or the fallback. A shared link can come back as "#lab=" or
 * "#lab&x", so only the name before them counts.
 */
export function viewFromHash<Id extends string>(views: readonly { id: Id }[], fallback: Id): Id {
  const hash = typeof location === "undefined" ? "" : location.hash.slice(1).split(/[=&?]/)[0];
  return views.find((view) => view.id === hash)?.id ?? fallback;
}

/** Writes the view into the address. Replaced, not pushed: Back still leaves the page. */
export function writeViewHash(id: string): void {
  if (typeof history === "undefined") {
    return;
  }
  history.replaceState(history.state, "", `${location.pathname}${location.search}#${id}`);
}

export function renderPageViews<Id extends string>(options: {
  label: string;
  views: readonly PageView<Id>[];
  active: Id;
  onSelect: (id: Id) => void;
  testId?: string;
}): TemplateResult | typeof nothing {
  const { label, views, active, onSelect, testId } = options;
  // One tab is a label pretending to be a choice; the page's own heading already names it.
  if (views.length < 2) {
    return nothing;
  }
  return html`<nav
    class="page-tabs page-views"
    role="tablist"
    aria-label=${label}
    data-testid=${testId ?? nothing}
  >
    ${views.map((view) => {
      const selected = view.id === active;
      return html`<a
        href=${`#${view.id}`}
        role="tab"
        data-view=${view.id}
        aria-selected=${selected ? "true" : "false"}
        data-active=${selected ? "true" : "false"}
        @click=${(event: MouseEvent) => {
          // A middle- or modifier-click still opens the view in a new tab, as a link should.
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) {
            return;
          }
          event.preventDefault();
          writeViewHash(view.id);
          onSelect(view.id);
        }}
        >${view.label}${view.count
          ? html`<span class="page-views__count" aria-label=${`, ${view.count}`}
              >${view.count}</span
            >`
          : nothing}</a
      >`;
    })}
  </nav>`;
}
