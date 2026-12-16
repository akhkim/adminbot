import { html } from "lit";
import type { MemberMapMember } from "../data/member-map.ts";

// The size asked of Slack and Gravatar for a face: a 20px circle, sharp on a 3x screen.
const AVATAR_THUMB_PX = 72;

/**
 * A small copy of a face for its 20px circle. Slack keeps every avatar in fixed sizes under one name
 * (`…_512.jpg` beside `…_72.jpg`; `…-512` on ca.slack-edge.com) and Gravatar takes the size as
 * `s=`, so asking for the small one saves fetching a 512px photo per circle. Any other address (an
 * uploaded photo) is used as it is.
 */
export function avatarThumbUrl(url: string): string {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return url;
  }
  const size = String(AVATAR_THUMB_PX);
  if (host === "ca.slack-edge.com") {
    return url.replace(/-(?:\d+|original)$/, `-${size}`);
  }
  if (host.endsWith("slack-edge.com")) {
    return url.replace(/_(?:\d+|original)(\.[a-z]+)$/i, (_match, ext: string) => `_${size}${ext}`);
  }
  if (host.endsWith("gravatar.com")) {
    return url.replace(/([?&]s=)\d+/, (_match, key: string) => `${key}${size}`);
  }
  return url;
}

// If the small copy is missing, fall back once to the address the service gave.
function onAvatarError(event: Event): void {
  const img = event.currentTarget as HTMLImageElement;
  const full = img.dataset.full;
  if (full && img.getAttribute("src") !== full) {
    img.setAttribute("src", full);
  }
}

export function renderAvatar(member: MemberMapMember) {
  return member.avatar_url
    ? html`<img
        class="member-map__avatar"
        src=${avatarThumbUrl(member.avatar_url)}
        data-full=${member.avatar_url}
        alt=""
        title=${member.name}
        width="20"
        height="20"
        loading="lazy"
        decoding="async"
        @error=${onAvatarError}
      />`
    : html`<span class="member-map__avatar member-map__avatar--fallback" title=${member.name}
        >${member.name.slice(0, 1).toUpperCase()}</span
      >`;
}
