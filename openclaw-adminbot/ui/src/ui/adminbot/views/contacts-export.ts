import "../../../styles/contacts-export.css";
import { html, LitElement, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import {
  CONTACTS_EXPORT_ADDRESSES,
  contactsCalendarUrl,
  contactsGuestList,
  contactsMailtoUrl,
  contactsOutlookCsv,
  contactsOutlookEventUrl,
  contactsRowAddress,
  contactsVcard,
  type ContactsExportAddress,
  type ContactsExportGroup,
  type ContactsExportGroupKind,
  type ContactsExportGroups,
  type ContactsExportPurpose,
  type ContactsExportResult,
  type ContactsExportRow,
} from "../../../../../extensions/adminbot/src/contracts/contacts-export.js";
import { memberAuthHeaders } from "../api/device-clock.ts";

const KINDS: { kind: ContactsExportGroupKind; label: string }[] = [
  { kind: "channel", label: "Channel" },
  { kind: "project", label: "Project" },
  { kind: "type", label: "Member type" },
  { kind: "member", label: "People" },
];

const PURPOSES: { value: ContactsExportPurpose; label: string }[] = [
  { value: "calendar", label: "Calendar invite" },
  { value: "email", label: "Email" },
];

// Remembered per browser: somebody who schedules keeps scheduling.
const PURPOSE_KEY = "adminbot.contactsExport.purpose";
// Above this many rows a name filter earns its place.
const ROW_FILTER_FROM = 12;

// Remembered like the purpose: a member who wants sign-in addresses wants them every time.
const ADDRESS_KEY = "adminbot.contactsExport.address";

function storedAddress(): ContactsExportAddress {
  try {
    const value = globalThis.localStorage?.getItem(ADDRESS_KEY);
    return CONTACTS_EXPORT_ADDRESSES.find((entry) => entry.value === value)?.value ?? "best";
  } catch {
    return "best";
  }
}

function storedPurpose(): ContactsExportPurpose {
  try {
    return globalThis.localStorage?.getItem(PURPOSE_KEY) === "email" ? "email" : "calendar";
  } catch {
    return "calendar";
  }
}

/**
 * Collaborate's "Export contacts" fold: pick a Slack channel, project, member type or people by
 * hand, then copy their addresses, open a prefilled Calendar event or email, or save them to Google
 * Contacts or Outlook.
 *
 * Closed by default and fetches nothing until opened, so the Collaborate tab's first paint is the
 * same as without it. Everything after a group's one fetch (unticking people, switching purpose,
 * both files, both links) happens here with the formatters the server tests, at no extra request.
 */
export class ContactsExport extends LitElement {
  @property() baseUrl = "";
  @property() sessionToken = "";
  /** On a view of its own there is nothing to unfold: the choices show, and load, straight away. */
  @property({ type: Boolean }) standalone = false;
  @state() private groups: ContactsExportGroups | null = null;
  @state() private kind: ContactsExportGroupKind | "" = "";
  @state() private pick = "";
  @state() private types: string[] = [];
  @state() private chosen = new Set<string>();
  @state() private peopleFilter = "";
  @state() private result: ContactsExportResult | null = null;
  @state() private dropped = new Set<string>();
  @state() private rowFilter = "";
  @state() private purpose: ContactsExportPurpose = storedPurpose();
  @state() private address: ContactsExportAddress = storedAddress();
  @state() private alumni = false;
  @state() private busy = false;
  @state() private notice = "";
  private generation = 0;

  protected override createRenderRoot() {
    return this;
  }

  protected override willUpdate(changed: PropertyValues) {
    if (changed.has("sessionToken") || changed.has("baseUrl")) {
      this.generation++;
      this.groups = null;
      this.kind = "";
      this.clearSelection();
      this.notice = "";
      this.busy = false;
    }
  }

  override disconnectedCallback() {
    this.generation++;
    super.disconnectedCallback();
  }

  private clearSelection() {
    this.pick = "";
    this.types = [];
    this.chosen = new Set();
    this.peopleFilter = "";
    this.clearResult();
  }

  private clearResult() {
    this.result = null;
    this.dropped = new Set();
    this.rowFilter = "";
  }

  private async request<T>(query: URLSearchParams): Promise<T | undefined> {
    const generation = ++this.generation;
    if (this.alumni) {
      query.set("alumni", "1");
    }
    const search = query.toString();
    this.busy = true;
    this.notice = "";
    try {
      const response = await fetch(
        `${this.baseUrl.replace(/\/$/u, "")}/lab-sharing/contacts${search ? `?${search}` : ""}`,
        { headers: memberAuthHeaders(this.sessionToken), signal: AbortSignal.timeout(15_000) },
      );
      const data = await response.json();
      if (generation !== this.generation) {
        return undefined;
      }
      if (!response.ok) {
        throw new Error(data.error?.message ?? "Could not load contacts.");
      }
      return data as T;
    } catch (error) {
      if (generation === this.generation) {
        this.notice = error instanceof Error ? error.message : "Could not load contacts.";
      }
      return undefined;
    } finally {
      if (generation === this.generation) {
        this.busy = false;
      }
    }
  }

  private available(groups: ContactsExportGroups) {
    return KINDS.filter(({ kind }) =>
      kind === "channel"
        ? groups.channels.length
        : kind === "project"
          ? groups.projects.length
          : kind === "type"
            ? groups.types.length
            : groups.people.length,
    );
  }

  private async loadGroups() {
    const groups = await this.request<ContactsExportGroups>(new URLSearchParams());
    if (!groups) {
      return;
    }
    this.groups = groups;
    const kinds = this.available(groups).map((entry) => entry.kind);
    if (!this.kind || !kinds.includes(this.kind)) {
      this.kind = kinds[0] ?? "";
      this.clearSelection();
    }
  }

  private selectionQuery(): URLSearchParams | undefined {
    const query = new URLSearchParams();
    if ((this.kind === "channel" || this.kind === "project") && this.pick) {
      query.set(this.kind, this.pick);
    } else if (this.kind === "type" && this.types.length) {
      for (const type of this.types) {
        query.append("type", type);
      }
    } else if (this.kind === "member" && this.chosen.size) {
      for (const id of this.chosen) {
        query.append("member", id);
      }
    } else {
      return undefined;
    }
    return query;
  }

  private async loadResult() {
    const query = this.selectionQuery();
    this.clearResult();
    if (!query) {
      return;
    }
    const asked = query.toString();
    const result = await this.request<ContactsExportResult>(query);
    if (result && this.selectionQuery()?.toString() === asked) {
      this.result = result;
    }
  }

  private async setAlumni(on: boolean) {
    this.alumni = on;
    await this.loadGroups();
    if (this.selectionQuery()) {
      await this.loadResult();
    }
  }

  private setPurpose(purpose: ContactsExportPurpose) {
    this.purpose = purpose;
    this.notice = "";
    try {
      globalThis.localStorage?.setItem(PURPOSE_KEY, purpose);
    } catch {
      // A browser that refuses storage just forgets the choice.
    }
  }

  private setAddress(address: ContactsExportAddress) {
    this.address = address;
    this.notice = "";
    try {
      globalThis.localStorage?.setItem(ADDRESS_KEY, address);
    } catch {
      // A browser that refuses storage just forgets the choice.
    }
  }

  private kept(): ContactsExportRow[] {
    return this.result?.contacts.filter((row) => !this.dropped.has(row.id)) ?? [];
  }

  private addresses(): string[] {
    const list = contactsGuestList(this.kept(), this.purpose, this.address);
    return list ? list.split(", ") : [];
  }

  private async copy() {
    try {
      await navigator.clipboard.writeText(this.addresses().join(", "));
      this.notice = "Copied.";
    } catch {
      this.notice = "The browser blocked copying. Select the addresses below instead.";
    }
  }

  private download(format: "vcf" | "csv") {
    if (!this.result) {
      return;
    }
    const rows = this.kept();
    const label = this.result.group.label;
    const body = format === "vcf" ? contactsVcard(rows, label) : contactsOutlookCsv(rows, label);
    const blob = new Blob([body], {
      type: format === "vcf" ? "text/vcard;charset=utf-8" : "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    const stem = label
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, "-")
      .replace(/^-|-$/gu, "");
    link.download = `${stem.slice(0, 60) || "contacts"}.${format}`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  private renderKinds(groups: ContactsExportGroups) {
    const kinds = this.available(groups);
    if (kinds.length < 2) {
      return nothing;
    }
    return html`<div
      class="projects__modes contacts-export__kinds"
      role="tablist"
      aria-label="Group by"
    >
      ${kinds.map(
        (entry) =>
          html`<button
            type="button"
            role="tab"
            class="projects__mode"
            aria-selected=${this.kind === entry.kind ? "true" : "false"}
            @click=${() => {
              if (this.kind !== entry.kind) {
                this.kind = entry.kind;
                this.clearSelection();
              }
            }}
          >
            ${entry.label}
          </button>`,
      )}
    </div>`;
  }

  private renderSelect(label: string, options: ContactsExportGroup[], placeholder: string) {
    return html`<select
      aria-label=${label}
      ?disabled=${this.busy}
      @change=${(e: Event) => {
        this.pick = (e.target as HTMLSelectElement).value;
        void this.loadResult();
      }}
    >
      <option value="" ?selected=${!this.pick}>${placeholder}</option>
      ${options.map(
        (group) =>
          html`<option value=${group.key} ?selected=${this.pick === group.key}>
            ${group.label} (${group.count})
          </option>`,
      )}
    </select>`;
  }

  private renderTypes(options: ContactsExportGroup[]) {
    return html`<div class="contacts-export__checks" role="group" aria-label="Member types">
      ${options.map(
        (group) =>
          html`<label>
            <input
              type="checkbox"
              .checked=${this.types.includes(group.key)}
              ?disabled=${this.busy}
              @change=${(e: Event) => {
                const on = (e.target as HTMLInputElement).checked;
                this.types = on
                  ? [...this.types, group.key]
                  : this.types.filter((type) => type !== group.key);
                void this.loadResult();
              }}
            />
            ${group.label} <span class="contacts-export__muted">${group.count}</span>
          </label>`,
      )}
    </div>`;
  }

  private renderPeople(people: ContactsExportGroups["people"]) {
    const needle = this.peopleFilter.trim().toLowerCase();
    const shown = needle
      ? people.filter((person) => person.name.toLowerCase().includes(needle))
      : people;
    return html`<input
        type="search"
        class="contacts-export__search"
        placeholder="Find people"
        aria-label="Find people"
        .value=${this.peopleFilter}
        @input=${(e: Event) => {
          this.peopleFilter = (e.target as HTMLInputElement).value;
        }}
      />
      <div class="contacts-export__people" role="group" aria-label="People">
        ${shown.map(
          (person) =>
            html`<label>
              <input
                type="checkbox"
                .checked=${this.chosen.has(person.id)}
                @change=${(e: Event) => {
                  const next = new Set(this.chosen);
                  if ((e.target as HTMLInputElement).checked) {
                    next.add(person.id);
                  } else {
                    next.delete(person.id);
                  }
                  this.chosen = next;
                  this.clearResult();
                }}
              />
              ${person.name}
            </label>`,
        )}
      </div>
      ${this.chosen.size && !this.result
        ? html`<button
            type="button"
            class="btn primary contacts-export__use"
            ?disabled=${this.busy}
            @click=${() => void this.loadResult()}
          >
            Get ${this.chosen.size} ${this.chosen.size === 1 ? "address" : "addresses"}
          </button>`
        : nothing}`;
  }

  private renderPicker(groups: ContactsExportGroups) {
    if (!this.available(groups).length) {
      return html`<p class="contacts-export__muted">Nobody to export yet.</p>`;
    }
    return html`${this.renderKinds(groups)}
    ${this.kind === "channel"
      ? this.renderSelect("Slack channel", groups.channels, "Choose a channel")
      : this.kind === "project"
        ? this.renderSelect("Project", groups.projects, "Choose a project")
        : this.kind === "type"
          ? this.renderTypes(groups.types)
          : this.renderPeople(groups.people)}`;
  }

  private renderRows(result: ContactsExportResult) {
    const needle = this.rowFilter.trim().toLowerCase();
    const rows = needle
      ? result.contacts.filter((row) => row.name.toLowerCase().includes(needle))
      : result.contacts;
    return html`${result.contacts.length > ROW_FILTER_FROM
        ? html`<input
            type="search"
            class="contacts-export__search"
            placeholder="Filter names"
            aria-label="Filter names"
            .value=${this.rowFilter}
            @input=${(e: Event) => {
              this.rowFilter = (e.target as HTMLInputElement).value;
            }}
          />`
        : nothing}
      <ul class="contacts-export__rows" data-testid="contacts-export-rows">
        ${rows.map((row) => {
          const address = contactsRowAddress(row, this.purpose, this.address);
          return html`<li>
            <label>
              <input
                type="checkbox"
                aria-label=${`Include ${row.name}`}
                .checked=${!this.dropped.has(row.id)}
                @change=${(e: Event) => {
                  const next = new Set(this.dropped);
                  if ((e.target as HTMLInputElement).checked) {
                    next.delete(row.id);
                  } else {
                    next.add(row.id);
                  }
                  this.dropped = next;
                  this.notice = "";
                }}
              />
              <span class="contacts-export__name">${row.name}</span>
              <span class="contacts-export__address">${address}</span>
            </label>
          </li>`;
        })}
      </ul>`;
  }

  private renderResult(result: ContactsExportResult) {
    const addresses = this.addresses();
    const count = addresses.length;
    return html`
      <div class="contacts-export__purpose" role="radiogroup" aria-label="Use addresses for">
        ${PURPOSES.map(
          (entry) =>
            html`<label>
              <input
                type="radio"
                name="contacts-export-purpose"
                .checked=${this.purpose === entry.value}
                @change=${() => this.setPurpose(entry.value)}
              />
              ${entry.label}
            </label>`,
        )}
      </div>
      ${result.contacts.length
        ? html`${this.renderRows(result)}
            <p class="contacts-export__list" data-testid="contacts-export-list">
              ${addresses.join(", ")}
            </p>
            <div class="contacts-export__actions">
              <button
                type="button"
                class="btn primary"
                ?disabled=${!count}
                @click=${() => void this.copy()}
              >
                Copy ${count} ${count === 1 ? "address" : "addresses"}
              </button>
              ${count
                ? this.purpose === "calendar"
                  ? html`<a
                        class="btn btn--sm"
                        target="_blank"
                        rel="noopener noreferrer"
                        href=${contactsCalendarUrl(addresses, result.group.label)}
                        >New Calendar event</a
                      ><a
                        class="btn btn--sm"
                        target="_blank"
                        rel="noopener noreferrer"
                        href=${contactsOutlookEventUrl(addresses, result.group.label)}
                        >Outlook event</a
                      >`
                  : html`<a class="btn btn--sm" href=${contactsMailtoUrl(addresses)}>New email</a>`
                : nothing}
            </div>
            <div class="contacts-export__actions">
              <span class="contacts-export__muted">Save to</span>
              <button
                type="button"
                class="btn btn--sm"
                ?disabled=${!count}
                @click=${() => this.download("vcf")}
              >
                Google Contacts
              </button>
              <button
                type="button"
                class="btn btn--sm"
                ?disabled=${!count}
                @click=${() => this.download("csv")}
              >
                Outlook
              </button>
            </div>`
        : html`<p class="contacts-export__muted">Nobody here has an address on file.</p>`}
      ${result.unreachable.length
        ? html`<p class="contacts-export__muted" data-testid="contacts-export-unreachable">
            No address on file: ${result.unreachable.map((member) => member.name).join(", ")}
          </p>`
        : nothing}
    `;
  }

  override updated() {
    if (this.standalone && this.sessionToken && !this.groups && !this.busy && !this.notice) {
      void this.loadGroups();
    }
  }

  override render() {
    if (!this.sessionToken) {
      return nothing;
    }
    if (this.standalone) {
      return html`<div class="contacts-export contacts-export--standalone">
        ${this.renderBody()}
      </div>`;
    }
    return html`<details
      class="adminbot-fold contacts-export"
      @toggle=${(event: Event) => {
        if ((event.target as HTMLDetailsElement).open && !this.groups && !this.busy) {
          void this.loadGroups();
        }
      }}
    >
      <summary>Export contacts</summary>
      ${this.renderBody()}
    </details>`;
  }

  private renderBody() {
    return html`
      <div class="contacts-export__body">
        ${this.groups ? this.renderPicker(this.groups) : nothing}
        ${this.result ? this.renderResult(this.result) : nothing}
        ${this.notice || this.busy
          ? html`<p role="status" class="contacts-export__muted">${this.notice || "Loading…"}</p>`
          : nothing}
        ${this.groups
          ? html`<details class="contacts-export__advanced" ?open=${this.address !== "best"}>
              <summary class="contacts-export__advanced-summary">Advanced</summary>
              <label class="contacts-export__field">
                Which address
                <select
                  data-testid="contacts-export-address"
                  @change=${(e: Event) =>
                    this.setAddress((e.target as HTMLSelectElement).value as ContactsExportAddress)}
                >
                  ${CONTACTS_EXPORT_ADDRESSES.map(
                    (entry) =>
                      html`<option value=${entry.value} ?selected=${this.address === entry.value}>
                        ${entry.label}
                      </option>`,
                  )}
                </select>
              </label>
              <label>
                <input
                  type="checkbox"
                  .checked=${this.alumni}
                  ?disabled=${this.busy}
                  @change=${(e: Event) =>
                    void this.setAlumni((e.target as HTMLInputElement).checked)}
                />
                Include alumni
              </label>
            </details>`
          : nothing}
      </div>
    `;
  }
}

if (!customElements.get("adminbot-contacts-export")) {
  customElements.define("adminbot-contacts-export", ContactsExport);
}
