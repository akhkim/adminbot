// Attaches practice mode to the page. Called once from main.ts, after the error reporter, so the
// error reporter's own fetch wrapper sits inside this one.
import { createPracticeFetch } from "./practice-fetch.ts";
import "./practice-elements.ts";
import { confirmRealSend, showPracticeNotSent } from "./practice-elements.ts";
import {
  isPracticeOn,
  practiceBaseUrl,
  practiceState,
  refreshPractice,
  refreshPracticeIfSessionChanged,
  setPracticeFetch,
} from "./practice-store.ts";

let installed = false;

export function installAdminBotPracticeMode(): void {
  // Wrapped whole: the app has to start even if this cannot be set up (the server still gates).
  try {
    if (installed || typeof window === "undefined" || typeof window.fetch !== "function") {
      return;
    }
    installed = true;
    const pageFetch = window.fetch.bind(window);
    setPracticeFetch(pageFetch);
    window.fetch = createPracticeFetch({
      fetch: pageFetch,
      baseUrl: practiceBaseUrl,
      isPracticeOn,
      // Only accounts that practise are asked; everybody else's sends are as they were.
      shouldConfirm: () => practiceState().has_record,
      confirmRealSend,
      onNotSent: showPracticeNotSent,
      onRequest: refreshPracticeIfSessionChanged,
    });
    window.addEventListener("storage", () => refreshPracticeIfSessionChanged());
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        void refreshPractice();
      }
    });
    void refreshPractice();
  } catch {
    // The page works without it.
  }
}
