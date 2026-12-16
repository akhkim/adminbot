import { assistantRoutes } from "./assistant.js";
// Every authenticated route, zone by zone, in the order the old if-chain tried them. No two zones
// claim the same method and path, so the zone order only has to keep each zone's own order.
import { automationHealthRoutes } from "./automation-health.js";
import { badgesRoutes } from "./badges.js";
import { calendarRoutes } from "./calendar.js";
import { collaboratorChatRoutes } from "./collaborator-chats.js";
import { conferencePapersRoutes } from "./conference-papers.js";
import { deadlinesRoutes } from "./deadlines.js";
import { deliveriesRoutes } from "./deliveries.js";
import { directoryRoutes } from "./directory.js";
import { emailReviewRoutes } from "./email-review.js";
import { errorLogRoutes } from "./error-log.js";
import { eventsRoutes } from "./events.js";
import { fieldUpdateRoutes } from "./field-updates.js";
import { governanceRoutes } from "./governance.js";
import { labSharingRoutes } from "./lab-sharing.js";
import { logisticsRoutes } from "./logistics.js";
import { mailThreadRoutes } from "./mail-threads.js";
import { meetingsRoutes } from "./meetings.js";
import { membersRoutes } from "./members.js";
import { notificationDraftsRoutes } from "./notification-drafts.js";
import { nudgesRoutes } from "./nudges.js";
import { onboardingRoutes } from "./onboarding.js";
import { openapiRoutes } from "./openapi.js";
import { paperAdminRoutes } from "./paper-admin.js";
import { paperMentorRoutes } from "./papermentor.js";
import { papersRoutes } from "./papers.js";
import { posterPrintingRoutes } from "./poster-printing.js";
import { practiceRoutes } from "./practice.js";
import { profileRoutes } from "./profile.js";
import { reimbursementStepsRoutes } from "./reimbursement-steps.js";
import { reimbursementsRoutes } from "./reimbursements.js";
import { reviewsRoutes } from "./reviews.js";
import type { Route } from "./router.js";
import { raListIntakeRoutes } from "./ra-list-intake.js";
import { scheduledMemberChangeRoutes } from "./scheduled-member-changes.js";
import { slackConversationRoutes } from "./slack-conversations.js";
import { slidesRoutes } from "./slides.js";
import { travelRoutes } from "./travel.js";
import { usageRoutes } from "./usage.js";
import { workspaceRoutes } from "./workspace.js";

export const AUTHENTICATED_ROUTES: readonly Route[] = [
  ...practiceRoutes,
  ...profileRoutes,
  ...notificationDraftsRoutes,
  ...reviewsRoutes,
  ...paperMentorRoutes,
  ...deadlinesRoutes,
  ...emailReviewRoutes,
  ...mailThreadRoutes,
  ...slackConversationRoutes,
  ...fieldUpdateRoutes,
  ...automationHealthRoutes,
  ...usageRoutes,
  ...errorLogRoutes,
  ...deliveriesRoutes,
  ...directoryRoutes,
  ...conferencePapersRoutes,
  ...reimbursementsRoutes,
  ...reimbursementStepsRoutes,
  ...governanceRoutes,
  ...calendarRoutes,
  ...assistantRoutes,
  ...workspaceRoutes,
  ...badgesRoutes,
  ...paperAdminRoutes,
  ...collaboratorChatRoutes,
  ...labSharingRoutes,
  ...travelRoutes,
  ...eventsRoutes,
  ...scheduledMemberChangeRoutes,
  ...raListIntakeRoutes,
  ...membersRoutes,
  ...meetingsRoutes,
  ...posterPrintingRoutes,
  ...papersRoutes,
  ...nudgesRoutes,
  ...logisticsRoutes,
  ...onboardingRoutes,
  ...slidesRoutes,
  ...openapiRoutes,
];
