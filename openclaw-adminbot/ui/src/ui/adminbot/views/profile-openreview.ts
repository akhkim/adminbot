import { html } from "lit";
import type {
  OpenReviewAlumniReport,
  OpenReviewConnectionResponse,
  OpenReviewRosterExport,
} from "../../../../../extensions/adminbot/src/contracts/openreview-alumni.js";
import { t } from "../../../i18n/index.ts";
import type { AppViewState } from "../../app-view-state.ts";
import { authedJson, loadStoredMemberSession, resolveAdminBotBaseUrl } from "../auth/session.ts";

function download(name: string, body: string, mime = "application/json") {
  const url = URL.createObjectURL(new Blob([body], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}

function reportDownloadButton(
  state: AppViewState,
  label: string,
  options: {
    path: string;
    onSuccess: (body: unknown) => string;
  },
) {
  return html`<div class="profile__openreview-action">
    <button
      type="button"
      class="btn btn--sm"
      @click=${async (event: MouseEvent) => {
        const control = event.currentTarget as HTMLButtonElement;
        const status = control.nextElementSibling;
        const session = loadStoredMemberSession();
        if (!status || !session || session.impersonator) {
          return;
        }
        control.disabled = true;
        status.textContent = "Preparing download…";
        try {
          const result = await authedJson(
            resolveAdminBotBaseUrl(state.settings),
            options.path,
            "GET",
            session.sessionToken,
          );
          if (
            !control.isConnected ||
            loadStoredMemberSession()?.sessionToken !== session.sessionToken
          ) {
            return;
          }
          if ("unreachable" in result) {
            status.textContent = "AdminBot is unavailable. Try again shortly.";
          } else if (!result.response.ok) {
            const body = result.body as { error?: { message?: string } } | null;
            status.textContent = body?.error?.message ?? "The download is unavailable.";
          } else {
            status.textContent = options.onSuccess(result.body);
          }
        } catch {
          status.textContent = "The download failed. Try again shortly.";
        } finally {
          control.disabled = false;
        }
      }}
    >
      ${label}
    </button>
    <span role="status" class="profile__field-hint"></span>
  </div>`;
}

export function renderOpenReviewReports(state: AppViewState) {
  const reportPath = "/lab/openreview/report";
  return html`<section class="profile__section">
    <h2 class="profile__section-title">OpenReview reports</h2>
    ${renderOpenReviewConnect(state, "/lab/openreview/connect")}
    ${reportDownloadButton(state, "Export OpenReview roster data", {
      path: "/lab/openreview/exports",
      onSuccess(body) {
        const roster = body as OpenReviewRosterExport;
        download("jinesis-openreview-roster.json", prettyJson(roster));
        return (
          "OpenReview data for " +
          roster.members.length +
          " of " +
          roster.members_with_openreview_id +
          " linked members downloaded."
        );
      },
    })}
    ${reportDownloadButton(state, "Download newsletter draft", {
      path: reportPath,
      onSuccess(body) {
        const report = body as OpenReviewAlumniReport;
        download("jinesis-achievements.md", report.newsletter, "text/markdown;charset=utf-8");
        return (
          "Draft downloaded. OpenReview data for " +
          report.members_with_data +
          " of " +
          report.members_with_openreview_id +
          " linked members."
        );
      },
    })}
    ${reportDownloadButton(state, "Export alumni matches", {
      path: reportPath,
      onSuccess(body) {
        const { groups } = body as OpenReviewAlumniReport;
        download("jinesis-alumni-matches.json", prettyJson(groups));
        return groups.length + (groups.length === 1 ? " group downloaded." : " groups downloaded.");
      },
    })}
  </section>`;
}

type OpenReviewConnectStep = "signin" | "verification" | "token" | "connected";

function setOpenReviewConnectStep(form: HTMLFormElement, step: OpenReviewConnectStep) {
  for (const fields of form.querySelectorAll<HTMLFieldSetElement>("fieldset[data-step]")) {
    const active = fields.dataset.step === step;
    fields.hidden = !active;
    fields.disabled = !active;
  }
  for (const button of form.querySelectorAll<HTMLButtonElement>("[data-show-at]")) {
    button.hidden = button.dataset.showAt !== step;
  }
  const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
  if (submit) {
    submit.hidden = step === "connected";
  }
  if (step !== "verification") {
    delete form.dataset.verificationId;
  }
}

export function renderOpenReviewMemberConnection(state: AppViewState) {
  return html`<section class="profile__section">
    ${renderOpenReviewConnect(state, "/profile/openreview/connect")}
  </section>`;
}

function renderOpenReviewConnect(
  state: AppViewState,
  path: "/lab/openreview/connect" | "/profile/openreview/connect",
) {
  return html`<div>
    <button
      type="button"
      class="btn btn--sm"
      data-testid="openreview-connect-open"
      @click=${(event: Event) => {
        const dialog = (event.currentTarget as HTMLElement).nextElementSibling;
        if (dialog instanceof HTMLDialogElement && !dialog.open) {
          dialog.showModal();
        }
      }}
    >
      ${t("profile.openreviewConnect.title")}
    </button>
    <dialog
      class="profile__openreview-dialog"
      aria-labelledby="profile-openreview-connect-title"
      @close=${(event: Event) => {
        const dialog = event.currentTarget as HTMLDialogElement;
        const form = dialog.querySelector("form");
        if (form) {
          form.reset();
          setOpenReviewConnectStep(form, "signin");
        }
        const status = dialog.querySelector("[role=status]");
        if (status) {
          status.textContent = "";
        }
      }}
      @cancel=${(event: Event) => {
        const dialog = event.currentTarget as HTMLDialogElement;
        if (dialog.querySelector<HTMLButtonElement>('[type="submit"]')?.disabled) {
          event.preventDefault();
        }
      }}
    >
      <h2 id="profile-openreview-connect-title">${t("profile.openreviewConnect.title")}</h2>
      <p>${t("profile.openreviewConnect.instructions")}</p>
      <form
        class="profile__form-row"
        autocomplete="off"
        @submit=${async (event: SubmitEvent) => {
          event.preventDefault();
          const form = event.currentTarget as HTMLFormElement;
          const dialog = form.closest("dialog");
          const submit = form.querySelector<HTMLButtonElement>('[type="submit"]');
          const close = form.querySelector<HTMLButtonElement>("[data-openreview-close]");
          const status = form.querySelector("[role=status]");
          const session = loadStoredMemberSession();
          if (!submit || !close || !status || !session || session.impersonator || submit.disabled) {
            return;
          }
          const body = Object.fromEntries(new FormData(form));
          if (form.dataset.verificationId) {
            body.verification_id = form.dataset.verificationId;
          }
          for (const input of form.querySelectorAll<HTMLInputElement>(
            'input[type="password"], input[name="code"]',
          )) {
            input.value = "";
          }
          submit.disabled = true;
          close.disabled = true;
          for (const button of form.querySelectorAll<HTMLButtonElement>("[data-show-at]")) {
            button.disabled = true;
          }
          status.textContent = t("profile.openreviewConnect.connecting");
          try {
            const result = await authedJson(
              resolveAdminBotBaseUrl(state.settings),
              path,
              "POST",
              session.sessionToken,
              body,
            );
            if (!dialog?.open || loadStoredMemberSession()?.sessionToken !== session.sessionToken) {
              return;
            }
            if ("response" in result) {
              const response = result.body as
                | OpenReviewConnectionResponse
                | { error?: { message?: string } }
                | null;
              if (result.response.ok && response && "connected" in response && response.connected) {
                setOpenReviewConnectStep(form, "connected");
                status.textContent = t("profile.openreviewConnect.connected");
                close.focus();
              } else if (
                result.response.status === 202 &&
                response &&
                "verification_id" in response
              ) {
                form.dataset.verificationId = response.verification_id;
                setOpenReviewConnectStep(form, "verification");
                status.textContent = t(
                  response.method === "emailOtp"
                    ? "profile.openreviewConnect.emailCode"
                    : "profile.openreviewConnect.authenticatorCode",
                );
                form.querySelector<HTMLInputElement>('[name="code"]')?.focus();
              } else {
                if (result.response.status === 410) {
                  setOpenReviewConnectStep(form, "signin");
                }
                status.textContent =
                  (response && "error" in response ? response.error?.message : undefined) ??
                  t("profile.openreviewConnect.requestFailed");
              }
            } else {
              status.textContent = t("profile.openreviewConnect.requestFailed");
            }
          } catch {
            if (dialog?.open) {
              status.textContent = t("profile.openreviewConnect.requestFailed");
            }
          } finally {
            submit.disabled = false;
            close.disabled = false;
            for (const button of form.querySelectorAll<HTMLButtonElement>("[data-show-at]")) {
              button.disabled = false;
            }
          }
        }}
      >
        <fieldset data-step="signin" class="profile__form-row">
          <label class="profile__form-row">
            <span class="profile__form-label">${t("profile.openreviewConnect.email")}</span>
            <input class="input" name="email" type="email" autocomplete="off" required />
          </label>
          <label class="profile__form-row">
            <span class="profile__form-label">${t("profile.openreviewConnect.password")}</span>
            <input class="input" name="password" type="password" autocomplete="off" required />
          </label>
        </fieldset>
        <fieldset data-step="verification" class="profile__form-row" hidden disabled>
          <label class="profile__form-row">
            <span class="profile__form-label">${t("profile.openreviewConnect.code")}</span>
            <input
              class="input"
              name="code"
              type="text"
              inputmode="numeric"
              autocomplete="one-time-code"
              maxlength="32"
              required
            />
          </label>
        </fieldset>
        <fieldset data-step="token" class="profile__form-row" hidden disabled>
          <label class="profile__form-row">
            <span class="profile__form-label">${t("profile.openreviewConnect.token")}</span>
            <input
              class="input"
              name="token"
              type="password"
              autocomplete="off"
              spellcheck="false"
              maxlength="16000"
              required
            />
          </label>
        </fieldset>
        <div class="profile__openreview-dialog-actions">
          <button
            class="btn btn--sm"
            type="button"
            data-show-at="signin"
            @click=${(event: Event) => {
              const form = (event.currentTarget as HTMLButtonElement).form;
              if (form) {
                setOpenReviewConnectStep(form, "token");
              }
            }}
          >
            ${t("profile.openreviewConnect.useToken")}
          </button>
          <button
            class="btn btn--sm"
            type="button"
            data-show-at="token"
            hidden
            @click=${(event: Event) => {
              const form = (event.currentTarget as HTMLButtonElement).form;
              if (form) {
                form.reset();
                setOpenReviewConnectStep(form, "signin");
              }
            }}
          >
            ${t("profile.openreviewConnect.usePassword")}
          </button>
          <button
            class="btn btn--sm"
            type="button"
            data-show-at="verification"
            hidden
            @click=${(event: Event) => {
              const form = (event.currentTarget as HTMLButtonElement).form;
              if (form) {
                form.reset();
                setOpenReviewConnectStep(form, "signin");
              }
            }}
          >
            ${t("profile.openreviewConnect.startOver")}
          </button>
          <button
            class="btn btn--sm"
            type="button"
            data-openreview-close
            @click=${(event: Event) =>
              (event.currentTarget as HTMLElement).closest("dialog")?.close()}
          >
            ${t("profile.openreviewConnect.close")}
          </button>
          <button class="btn btn--sm btn--primary" type="submit">
            ${t("profile.openreviewConnect.connect")}
          </button>
        </div>
        <span role="status" class="profile__field-hint"></span>
      </form>
    </dialog>
  </div>`;
}
