import { adminBotOutreachEmail } from "../../contracts/member-outreach-email.js";
// Composes an onboarding guide email and says what is still missing.
//
// Split from the send so the decision "may this go out yet" is pure and testable: the tab calls
// the same code to preview, and the route calls it again before touching Gmail. A placeholder that
// survives into a delivered email is the failure this exists to prevent -- "{contact_name}" reaching
// a collaborator is worse than the send not happening.
import { labCalendarAddUrl, resolveLabCalendar } from "../calendar/lab-calendar.js";
import { ADMINBOT_SEEDED_PORTAL_PASSWORD } from "../identity/auth.js";
import { adminBotLabCalendarId } from "./calendar-invite.js";
import { findOnboardingTemplate, type AdminBotOnboardingTemplate } from "./emails.js";

// Written into the DCS-address example in the member template as literal copy, not as a value the
// sender fills. Substitution must leave them alone.
const LITERAL_TOKENS = new Set(["first_letter_of_first_name", "full_last_name"]);

/** The basic welcome's preview and actual Reply-To must name the same human contact. */
export function onboardingWelcomeReplyTo(env: NodeJS.ProcessEnv): string {
  return adminBotOutreachEmail({
    correspondence_email: configuredEnvValue(env.ADMINBOT_REPLY_TO),
    email: configuredEnvValue(env.ADMINBOT_CONTACT_EMAILS),
  });
}

// Placeholders filled from deployment configuration rather than from the operator's form. These
// identify the workspace, so they live in the environment and not in the tracked copy.
//
// Required ones are only demanded when the template actually mentions them -- a rejection email
// needs no Slack invite link, so it must still send on a deployment that never configured one.
// Unset while needed is a refusal to send: a placeholder invite link is worse than no email.
const REQUIRED_DEPLOYMENT_TOKENS = {
  slack_invite_url: "ADMINBOT_SLACK_INVITE_URL",
  contact_emails: "ADMINBOT_CONTACT_EMAILS",
  bot_email: "ADMINBOT_BOT_EMAIL",
} as const;

// Optional ones degrade instead: the line carrying them is dropped from the body. Rule 1 forbids
// partially filling a line, so a line mentioning several optional tokens goes if any is unset.
const OPTIONAL_DEPLOYMENT_TOKENS = {
  pi_linkedin_url: "ADMINBOT_PI_LINKEDIN_URL",
  lab_x_url: "ADMINBOT_LAB_X_URL",
} as const;

// Deployment tokens that carry a generic fallback instead of refusing or dropping a line. Only
// safe for values that are purely illustrative: the fallback ships to a real recipient, so it must
// read correctly on a deployment that never configured anything. `email_format_example` shows what
// a "first initial + last name" DCS address looks like -- naming no one is the point, and the lab's
// own address is only a nicer illustration of the same rule.
const DEFAULTED_DEPLOYMENT_TOKENS = {
  email_format_example: {
    varName: "ADMINBOT_EMAIL_FORMAT_EXAMPLE",
    fallback: "zjin@cs.toronto.edu",
  },
  // The portal's own address. It was previously declared `required` on the alumni mail and marked
  // "derived" on the tab, which meant the field was hidden from the operator and filled by nobody:
  // every alumni send failed the required-values check with a value no one could supply. It is one
  // address for the whole deployment, so it belongs here with the other configured tokens.
  dashboard_url: {
    varName: "ADMINBOT_DASHBOARD_URL",
    fallback: "https://jinesis-admin.vercel.app/",
  },
  // The temporary password every seeded portal account starts with. It is the same string for
  // everyone, so asking an operator to retype it per send was a field that could only be got
  // wrong -- and a typo here locks somebody out of their own onboarding. Configured rather than
  // constant so a deployment that reseeds with a different password says so in one place.
  portal_password: {
    varName: "ADMINBOT_SEEDED_PORTAL_PASSWORD",
    fallback: ADMINBOT_SEEDED_PORTAL_PASSWORD,
  },
  // The "Jinesis What to Expect" handbook the coauthor-minor mail points at. One document for the
  // whole lab, like the portal address above, so it is configured here rather than retyped per
  // send -- a link an operator has to paste is a link that eventually goes out wrong or blank.
  what_to_expect_link: {
    varName: "ADMINBOT_WHAT_TO_EXPECT_URL",
    fallback:
      "https://docs.google.com/document/d/1wKAZCWfyXypKvP9hG7XUcDsdVqD3TqLDES-lQJL48UY/edit?usp=drive_link",
  },
  // The lab guidebook ("Guidebook for Jinesis Research Mentees"). The member welcome and the
  // Drive-folder catch-up mail link it; one document for the whole lab, so configured here like
  // the what-to-expect handbook. The doc itself is link-shared for commenting, so the link is
  // what gives a new member access -- nobody has to be added to it by address.
  guidebook_link: {
    varName: "ADMINBOT_GUIDEBOOK_URL",
    fallback:
      "https://docs.google.com/document/d/1H9Bt4z9uvDtieujh8Wp9YXDeLDhkq7vsKYGUvPnktN8/edit",
  },
} as const;

// The link that puts the lab calendar in the reader's own Google Calendar. Derived from the
// calendar id rather than configured as a URL of its own, so it cannot drift from the calendar
// members are actually granted. Optional, and keyed to the same variable that gates the grant:
// with ADMINBOT_LAB_EMAIL unset nobody is shared on the calendar, so a link that opens "calendar
// not found" is worse than the line being absent.
const LAB_CALENDAR_ADD_LINK_TOKEN = "lab_calendar_add_link";

/**
 * Every placeholder filled from the environment. Templates deliberately leave these out of
 * `required` -- the sender never types them -- so the "no undeclared placeholder" guard needs this
 * list to tell a configured token apart from a typo.
 */
export const ADMINBOT_DEPLOYMENT_TOKENS: readonly string[] = [
  ...Object.keys(REQUIRED_DEPLOYMENT_TOKENS),
  ...Object.keys(OPTIONAL_DEPLOYMENT_TOKENS),
  ...Object.keys(DEFAULTED_DEPLOYMENT_TOKENS),
  LAB_CALENDAR_ADD_LINK_TOKEN,
];

/**
 * Values the *sender* may leave blank. These never refuse the send, even if a template lists one
 * in `required`: a roster row with no name is still somebody to onboard, and holding their guide
 * back over a greeting is the worse outcome. A greeting that opens on the token -- "Hi
 * {first_name}," or "Dear {first_name}," -- becomes "Hi!" (see `unnamedGreeting`); anywhere else
 * the placeholder and one space in front of it disappear together, so a literal "{first_name}"
 * never reaches a recipient.
 */
export const ADMINBOT_OPTIONAL_VALUE_TOKENS: readonly string[] = ["first_name"];

/** An opening "Hi {first_name}," / "Dear {first_name}," line, for a recipient with no name. */
const NAMED_GREETING = /^(?:Hi|Hello|Dear) \{first_name\},/gmu;

/** Rewrites a name-led greeting to "Hi!" when there is no name to put in it. */
function unnamedGreeting(text: string, values: AdminBotOnboardingValues): string {
  return values.first_name?.trim() ? text : text.replaceAll(NAMED_GREETING, "Hi!");
}

const OPTIONAL_VALUE_TOKENS = new Set(ADMINBOT_OPTIONAL_VALUE_TOKENS);

/**
 * An environment value only when someone actually chose it.
 *
 * deploy/aurora/adminbot.env.example seeds thirteen variables as REPLACE_ME_WITH_... so an
 * operator can see what a complete file looks like. Those placeholders are non-empty, so a
 * deployment that installed the template and never edited a line passed every "is it set?" check
 * and failed much later, inside Slack or Gmail, with an error about the value rather than about
 * the configuration. Treating them as unset moves the failure back to the config check, which is
 * the one that can say which variable to set.
 */
export function configuredEnvValue(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  if (!value || value.startsWith("REPLACE_ME")) {
    return undefined;
  }
  return value;
}

/** `a@x, b@y` from a comma-separated env value, rendered as the copy reads it. */
function renderList(raw: string): string {
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .join(", ");
}

type DeploymentTokens = {
  values: Record<string, string>;
  /** Env var names a needed required token had no value for. */
  missing: string[];
  /** Optional tokens with no value; any line mentioning one is dropped. */
  unresolvedOptional: Set<string>;
};

function resolveDeploymentTokens(text: string, env: NodeJS.ProcessEnv): DeploymentTokens {
  const values: Record<string, string> = {};
  const missing: string[] = [];
  for (const [token, varName] of Object.entries(REQUIRED_DEPLOYMENT_TOKENS)) {
    if (!text.includes(`{${token}}`)) {
      continue;
    }
    const raw = configuredEnvValue(env[varName]);
    if (!raw) {
      missing.push(varName);
      continue;
    }
    values[token] = token === "contact_emails" ? renderList(raw) : raw;
  }
  for (const [token, { varName, fallback }] of Object.entries(DEFAULTED_DEPLOYMENT_TOKENS)) {
    if (!text.includes(`{${token}}`)) {
      continue;
    }
    values[token] = configuredEnvValue(env[varName]) ?? fallback;
  }
  const unresolvedOptional = new Set<string>();
  if (text.includes(`{${LAB_CALENDAR_ADD_LINK_TOKEN}}`)) {
    if (adminBotLabCalendarId(env)) {
      values[LAB_CALENDAR_ADD_LINK_TOKEN] = labCalendarAddUrl(resolveLabCalendar(env).id);
    } else {
      unresolvedOptional.add(LAB_CALENDAR_ADD_LINK_TOKEN);
    }
  }
  for (const [token, varName] of Object.entries(OPTIONAL_DEPLOYMENT_TOKENS)) {
    if (!text.includes(`{${token}}`)) {
      continue;
    }
    const raw = configuredEnvValue(env[varName]);
    if (raw) {
      values[token] = raw;
    } else {
      unresolvedOptional.add(token);
    }
  }
  return { values, missing, unresolvedOptional };
}

/** Drops whole lines that mention an optional token nothing configured a value for. */
function dropUnresolvedLines(body: string, unresolved: ReadonlySet<string>): string {
  if (unresolved.size === 0) {
    return body;
  }
  const lines: string[] = [];
  // Dropping a numbered step must not leave a hole ("1, 2, 4"): later steps in the same list shift
  // up. The list ends at the first line that is neither blank, numbered nor a "- " sub-bullet.
  let shift = 0;
  for (const line of body.split("\n")) {
    const dropped = [...unresolved].some((token) => line.includes(`{${token}}`));
    const numbered = /^(\d+)\. /u.exec(line);
    if (dropped) {
      if (numbered) {
        shift += 1;
      }
      continue;
    }
    if (shift > 0 && numbered) {
      lines.push(line.replace(/^\d+/u, String(Number(numbered[1]) - shift)));
      continue;
    }
    if (shift > 0 && line.trim() !== "" && !line.startsWith("- ")) {
      shift = 0;
    }
    lines.push(line);
  }
  const kept = lines;
  // A dropped bullet can leave a run of blank lines behind; collapse so the mail still reads.
  return kept.join("\n").replaceAll(/\n{3,}/gu, "\n\n");
}

export type AdminBotOnboardingValues = Readonly<Record<string, string | undefined>>;

/**
 * Copy the operator edited in the preview, standing in for the stored template.
 *
 * The edited text is still *filled*, not sent verbatim: the preview shows `{drive_folder_link}`
 * and `{slack_connect_link}` unresolved because neither exists until the send provisions them, so
 * an edited body has to go back through substitution or it would deliver the placeholder. Blank
 * means "no edit here" -- an operator who clears the subject box gets the template's subject rather
 * than an empty one.
 */
export type AdminBotGuideOverrides = { subject?: string; body?: string };

/** Placeholders left in composed copy, which is the one thing that must never reach a recipient. */
export function unfilledPlaceholders(text: string): string[] {
  return [
    ...new Set(
      [...text.matchAll(/\{([a-z_]+)\}/gu)]
        .map((match) => match[1] as string)
        .filter((token) => !LITERAL_TOKENS.has(token)),
    ),
  ];
}

export type AdminBotComposedGuide = {
  template_id: string;
  subject: string;
  body: string;
};

export type AdminBotGuideComposeResult =
  | { ok: true; guide: AdminBotComposedGuide }
  | {
      ok: false;
      missing: string[];
      /**
       * `missing-values` lists placeholder names the operator still has to supply;
       * `missing-environment` lists env var names the deployment has to set.
       */
      reason: "unknown-template" | "missing-values" | "missing-environment";
    };

// The leading-space capture is what lets an unset optional token take its punctuation with it:
// substituting "" alone would leave "Hi ,".
function fill(text: string, values: AdminBotOnboardingValues): string {
  return text.replaceAll(/( ?)\{([a-z_]+)\}/gu, (whole, space: string, token: string) => {
    if (LITERAL_TOKENS.has(token)) {
      return whole;
    }
    const value = values[token]?.trim();
    if (value) {
      return `${space}${value}`;
    }
    return OPTIONAL_VALUE_TOKENS.has(token) ? "" : whole;
  });
}

/**
 * Required placeholders with no usable value, in template order.
 *
 * `text` narrows the demand to what the copy being sent actually mentions. It matters only for
 * edited copy: an operator who deleted the sentence carrying `{drive_guide_link}` should not still
 * be asked for a Drive guide link. The stored copy uses every token it declares, so passing its own
 * body changes nothing.
 */
export function missingGuideValues(
  template: AdminBotOnboardingTemplate,
  values: AdminBotOnboardingValues,
  text?: string,
): string[] {
  return template.required.filter(
    (token) =>
      !OPTIONAL_VALUE_TOKENS.has(token) &&
      (text === undefined || text.includes(`{${token}}`)) &&
      !values[token]?.trim(),
  );
}

/**
 * Composes the email, or reports what is still needed. Never partially fills: a caller that gets
 * `ok: false` has nothing to send and a concrete list to ask the operator for.
 */
export function composeOnboardingGuide(
  templateId: string,
  values: AdminBotOnboardingValues,
  env: NodeJS.ProcessEnv = process.env,
  overrides: AdminBotGuideOverrides = {},
): AdminBotGuideComposeResult {
  const template = findOnboardingTemplate(templateId);
  if (!template) {
    return { ok: false, missing: [], reason: "unknown-template" };
  }
  const subjectSource = overrides.subject?.trim() ? overrides.subject : template.subject;
  const bodySource = overrides.body?.trim() ? overrides.body : template.body;
  const missing = missingGuideValues(template, values, `${subjectSource ?? ""}\n${bodySource}`);
  if (missing.length > 0) {
    return { ok: false, missing, reason: "missing-values" };
  }
  const deployment = resolveDeploymentTokens(`${subjectSource}\n${bodySource}`, env);
  if (deployment.missing.length > 0) {
    return { ok: false, missing: deployment.missing, reason: "missing-environment" };
  }
  const resolved = { ...values, ...deployment.values };
  // A supplement has no subject of its own because it is appended to another email; sending one
  // standalone still needs something in the header, so fall back rather than ship an empty subject.
  const subject = subjectSource
    ? fill(subjectSource, resolved)
    : "Working with the Jinesis AI Research Lab";
  return {
    ok: true,
    guide: {
      template_id: template.id,
      subject,
      body: fill(
        unnamedGreeting(dropUnresolvedLines(bodySource, deployment.unresolvedOptional), resolved),
        resolved,
      ),
    },
  };
}

/**
 * The Drive workspace folder name for a person: the first two parts of their name, joined.
 * "Andrew Kim" -> Zhijing-AndrewKim, "Maria Garcia Lopez" -> Zhijing-MariaGarcia, matching the
 * `Zhijing-StudentName` prototype the folder is copied from.
 */
export function driveWorkspaceFolderName(fullName: string): string {
  const parts = fullName.trim().split(/\s+/u).filter(Boolean);
  if (parts.length === 0) {
    throw new Error("a name is required to build the Drive workspace folder name");
  }
  return `Zhijing-${parts.slice(0, 2).join("")}`;
}

/** First name for `{first_name}`; the whole string when there is only one part. */
export function firstNameOf(fullName: string): string {
  return fullName.trim().split(/\s+/u).find(Boolean) ?? "";
}
