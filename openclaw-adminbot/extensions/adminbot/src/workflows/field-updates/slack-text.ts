// Which Slack DMs are worth asking the field-update route about. The plugin applies this before it
// calls the service, and the route applies it again, so an ordinary question never reaches the
// local model and never waits on it.
import { FIELD_UPDATE_TEXT_MAX } from "./parse.js";

const UPDATE_HINT =
  /\b(is now|are now|now (?:a|an|at|in)|set|change|changed|update|updated|move|moved|mark|marked)\b/iu;

export function looksLikeFieldUpdate(text: string): boolean {
  return text.length <= FIELD_UPDATE_TEXT_MAX && UPDATE_HINT.test(text);
}

/** An exact "yes" or "no" (a trailing full stop or "!" allowed), the only confirmation words. */
export function slackConfirmWord(text: string): "yes" | "no" | undefined {
  const word = text
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/u, "");
  return word === "yes" ? "yes" : word === "no" ? "no" : undefined;
}
