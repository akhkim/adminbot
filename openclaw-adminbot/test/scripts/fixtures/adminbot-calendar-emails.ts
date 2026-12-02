/**
 * Forwarded travel confirmations, as the secretary forwards them to the AdminBot mailbox, each with
 * the calendar extraction the email model returns for it and the events that must reach Google.
 *
 * The emails are shaped like the real Air Canada, United, Aeromexico, hotel and rail
 * confirmations (layout, field names, "+1" arrival marks); names, booking references and
 * addresses are made up. The model replies are recorded stand-ins for the local model and keep
 * the mistakes it makes: a Mexico City offset from before Mexico dropped daylight time, a
 * connection labelled with the trip's destination zone, offsets written where none were asked for.
 *
 * Used by test/scripts/adminbot-calendar-email-fixtures.test.ts and by the replay harness
 * scripts/adminbot-calendar-email-replay.ts, so the unit test and the live run check one list.
 */
import type { ModelCalendarRequest, ModelEmail } from "../../../scripts/adminbot-email-model.js";

export type ExpectedCalendarEvent = {
  summary: string;
  /** RFC3339 exactly as passed to gog --from / --to. */
  start: string;
  end: string;
  startTimeZone: string;
  endTimeZone: string;
  /** The description's opening lines (both local times, then the calendar's view), or none. */
  timesLines: string[];
  /** Whether the event carries a "⚠ Please confirm the times" block. */
  flagged: boolean;
};

export type CalendarEmailFixture = {
  id: string;
  /** What the person checking the calendar is looking at. */
  scenario: string;
  email: ModelEmail;
  modelReply: ModelCalendarRequest;
  expected: ExpectedCalendarEvent[];
};

const FORWARDER = { from: "assistant@example.org", fromName: "Assistant" };

function forwarded(from: string, date: string, subject: string, body: string): ModelEmail {
  return {
    ...FORWARDER,
    subject: `Fwd: ${subject}`,
    body: [
      "Please add to the trips calendar.",
      "",
      "---------- Forwarded message ---------",
      `From: ${from}`,
      `Date: ${date}`,
      `Subject: ${subject}`,
      "",
      body,
    ].join("\n"),
  };
}

const NO_FLIGHT = { startAirport: null, endAirport: null } as const;

export const CALENDAR_EMAIL_FIXTURES: CalendarEmailFixture[] = [
  {
    id: "aeromexico-one-way",
    scenario: "One-way flight, Mexico City → Toronto (Aeromexico)",
    email: forwarded(
      "Aeromexico <noreply@example-aeromexico.test>",
      "Mon, Nov 30, 2026 at 9:12 AM",
      "Your Aeromexico reservation confirmation - Booking code QXT4PL",
      `Reservation code: QXT4PL

Passenger: DOE/JANE MS

Flight      Date            Departure                         Arrival
AM 690      Fri 09 Jul 2027 Mexico City (MEX) 08:40 Terminal 2 Toronto (YYZ) 14:45 Terminal 3
Operated by Aeromexico · Economy Classic · Boeing 737 MAX 8

All times are local to each airport.`,
    ),
    modelReply: {
      calendar: "personal",
      events: [
        {
          summary: "Flight MEX → YYZ (Aeromexico AM 690)",
          // The model's memory of Mexico City still has daylight time (abolished in 2022).
          start: "2027-07-09T08:40:00-05:00",
          end: "2027-07-09T14:45:00-04:00",
          allDay: false,
          description: "Booking code QXT4PL. Terminal 2 → Terminal 3. Economy Classic.",
          location: "Mexico City International Airport (MEX)",
          startTimeZone: "America/Mexico_City",
          endTimeZone: "America/Toronto",
          startAirport: "MEX",
          endAirport: "YYZ",
          statedTimeZone: null,
        },
      ],
    },
    expected: [
      {
        summary: "Flight MEX → YYZ (Aeromexico AM 690)",
        start: "2027-07-09T08:40:00-06:00",
        end: "2027-07-09T14:45:00-04:00",
        startTimeZone: "America/Mexico_City",
        endTimeZone: "America/Toronto",
        timesLines: [
          "Departs MEX 08:40 Mexico City time · Arrives YYZ 14:45 Toronto time",
          "On the calendar (Toronto time): 10:40 – 14:45",
        ],
        flagged: false,
      },
    ],
  },
  {
    id: "air-canada-date-line",
    scenario: "Red-eye across the date line and back, Vancouver ⇄ Sydney (Air Canada)",
    email: forwarded(
      "Air Canada <confirmation@example-aircanada.test>",
      "Tue, Dec 1, 2026 at 7:45 PM",
      "Air Canada - Booking Confirmation - 7H2KQM",
      `Booking reference: 7H2KQM

Itinerary

Depart  Thu 14-Jan-2027
AC033   Vancouver (YVR) 23:40  →  Sydney (SYD) 09:30 +2 day(s)
        Arrives Sat 16-Jan-2027 · Boeing 787-9 · Premium Economy

Return  Thu 28-Jan-2027
AC034   Sydney (SYD) 11:25  →  Vancouver (YVR) 06:55
        Arrives Thu 28-Jan-2027 · Boeing 787-9 · Premium Economy

Passenger: Ms Jane Doe
Times shown are local times.`,
    ),
    modelReply: {
      calendar: "personal",
      events: [
        {
          summary: "Flight YVR → SYD (Air Canada AC033)",
          start: "2027-01-14T23:40:00",
          end: "2027-01-16T09:30:00",
          allDay: false,
          description: "Booking reference 7H2KQM. Premium Economy.",
          location: "Vancouver International Airport (YVR)",
          startTimeZone: "America/Vancouver",
          endTimeZone: "Australia/Sydney",
          startAirport: "YVR",
          endAirport: "SYD",
          statedTimeZone: null,
        },
        {
          summary: "Flight SYD → YVR (Air Canada AC034)",
          start: "2027-01-28T11:25:00",
          end: "2027-01-28T06:55:00",
          allDay: false,
          description: "Booking reference 7H2KQM. Premium Economy.",
          location: "Sydney Kingsford Smith Airport (SYD)",
          startTimeZone: "Australia/Sydney",
          endTimeZone: "America/Vancouver",
          startAirport: "SYD",
          endAirport: "YVR",
          statedTimeZone: null,
        },
      ],
    },
    expected: [
      {
        summary: "Flight YVR → SYD (Air Canada AC033)",
        start: "2027-01-14T23:40:00-08:00",
        end: "2027-01-16T09:30:00+11:00",
        startTimeZone: "America/Vancouver",
        endTimeZone: "Australia/Sydney",
        timesLines: [
          "Departs YVR 23:40 Vancouver time · Arrives SYD 09:30+2 Sydney time",
          "On the calendar (Toronto time): 02:40 – 17:30",
        ],
        flagged: true,
      },
      {
        // Lands at 06:55 on the date it left, five hours "before" take-off by the clock.
        summary: "Flight SYD → YVR (Air Canada AC034)",
        start: "2027-01-28T11:25:00+11:00",
        end: "2027-01-28T06:55:00-08:00",
        startTimeZone: "Australia/Sydney",
        endTimeZone: "America/Vancouver",
        timesLines: [
          "Departs SYD 11:25 Sydney time · Arrives YVR 06:55 Vancouver time",
          "On the calendar (Toronto time): 19:25 – 09:55+1",
        ],
        flagged: false,
      },
    ],
  },
  {
    id: "united-connection",
    scenario: "Connection through a third zone, Toronto → Chicago → San Francisco (United)",
    email: forwarded(
      "United Airlines <unitedairlines@example-united.test>",
      "Wed, Dec 2, 2026 at 11:03 AM",
      "eTicket Itinerary and Receipt for Confirmation K9VZ2D",
      `Confirmation Number: K9VZ2D

Monday, April 12, 2027
Flight 1 of 2  UA1012   Toronto, ON, CA (YYZ)  07:00 AM  →  Chicago, IL, US (ORD - O'Hare)  08:05 AM
Flight 2 of 2  UA1543   Chicago, IL, US (ORD - O'Hare)  09:30 AM  →  San Francisco, CA, US (SFO)  12:05 PM

Connection in Chicago: 1h 25m
Traveler: DOE/JANE`,
    ),
    modelReply: {
      calendar: "personal",
      events: [
        {
          summary: "Flight YYZ → ORD (United UA1012)",
          start: "2027-04-12T07:00:00",
          end: "2027-04-12T08:05:00",
          allDay: false,
          description: "Confirmation K9VZ2D. Flight 1 of 2.",
          location: "Toronto Pearson (YYZ)",
          startTimeZone: "America/Toronto",
          endTimeZone: "America/Chicago",
          startAirport: "YYZ",
          endAirport: "ORD",
          statedTimeZone: null,
        },
        {
          summary: "Flight ORD → SFO (United UA1543)",
          start: "2027-04-12T09:30:00",
          end: "2027-04-12T12:05:00",
          allDay: false,
          description: "Confirmation K9VZ2D. Flight 2 of 2.",
          location: "Chicago O'Hare (ORD)",
          // The connection labelled with the trip's destination: two hours late, 35-minute leg.
          startTimeZone: "America/Los_Angeles",
          endTimeZone: "America/Los_Angeles",
          startAirport: "ORD",
          endAirport: "SFO",
          statedTimeZone: null,
        },
      ],
    },
    expected: [
      {
        summary: "Flight YYZ → ORD (United UA1012)",
        start: "2027-04-12T07:00:00-04:00",
        end: "2027-04-12T08:05:00-05:00",
        startTimeZone: "America/Toronto",
        endTimeZone: "America/Chicago",
        timesLines: [
          "Departs YYZ 07:00 Toronto time · Arrives ORD 08:05 Chicago time",
          "On the calendar (Toronto time): 07:00 – 09:05",
        ],
        flagged: false,
      },
      {
        summary: "Flight ORD → SFO (United UA1543)",
        start: "2027-04-12T09:30:00-05:00",
        end: "2027-04-12T12:05:00-07:00",
        startTimeZone: "America/Chicago",
        endTimeZone: "America/Los_Angeles",
        timesLines: [
          "Departs ORD 09:30 Chicago time · Arrives SFO 12:05 Los Angeles time",
          "On the calendar (Toronto time): 10:30 – 15:05",
        ],
        flagged: false,
      },
    ],
  },
  {
    id: "hotel-zurich",
    scenario: "Hotel stay in a zone other than the calendar's (Zurich)",
    email: forwarded(
      "Hotel Limmatblick <reservations@example-hotel.test>",
      "Thu, Dec 3, 2026 at 4:20 PM",
      "Reservation confirmed - Hotel Limmatblick Zürich - No. 4471902",
      `Dear Ms Doe,

Thank you for your reservation.

Check-in:   Wednesday, 10 February 2027, from 15:00
Check-out:  Saturday, 13 February 2027, until 11:00
Room:       1 x Superior Double, 3 nights
Address:    Limmatquai 12, 8001 Zürich, Switzerland

Reservation number: 4471902`,
    ),
    modelReply: {
      calendar: "personal",
      events: [
        {
          summary: "Hotel Limmatblick Zürich",
          start: "2027-02-10T15:00:00",
          end: "2027-02-13T11:00:00",
          allDay: false,
          description: "Reservation 4471902. Superior Double, 3 nights.",
          location: "Limmatquai 12, 8001 Zürich, Switzerland",
          startTimeZone: "Europe/Zurich",
          endTimeZone: "Europe/Zurich",
          ...NO_FLIGHT,
          statedTimeZone: null,
        },
      ],
    },
    expected: [
      {
        summary: "Hotel Limmatblick Zürich",
        start: "2027-02-10T15:00:00+01:00",
        end: "2027-02-13T11:00:00+01:00",
        startTimeZone: "Europe/Zurich",
        endTimeZone: "Europe/Zurich",
        timesLines: [
          "Starts 15:00 Zurich time · Ends 11:00+3 Zurich time",
          "On the calendar (Toronto time): 09:00 – 05:00+3",
        ],
        flagged: false,
      },
    ],
  },
  {
    id: "train-london-paris",
    scenario: "Train between two zones, neither the calendar's (London → Paris)",
    email: forwarded(
      "Rail bookings <tickets@example-rail.test>",
      "Fri, Dec 4, 2026 at 8:02 AM",
      "Your e-tickets: London St Pancras Int'l to Paris Gare du Nord",
      `Booking reference: PNR 8XKW4T

Outbound · Monday 8 February 2027
Train 9014
Depart London St Pancras Int'l   09:01
Arrive Paris Gare du Nord         12:20
Coach 7, Seat 61 · Standard Premier

Check-in closes 30 minutes before departure. Times are local.`,
    ),
    modelReply: {
      calendar: "personal",
      events: [
        {
          summary: "Train London St Pancras → Paris Gare du Nord (9014)",
          start: "2027-02-08T09:01:00",
          end: "2027-02-08T12:20:00",
          allDay: false,
          description: "PNR 8XKW4T. Coach 7, seat 61. Check-in closes 30 minutes before.",
          location: "London St Pancras International",
          startTimeZone: "Europe/London",
          endTimeZone: "Europe/Paris",
          ...NO_FLIGHT,
          statedTimeZone: null,
        },
      ],
    },
    expected: [
      {
        summary: "Train London St Pancras → Paris Gare du Nord (9014)",
        start: "2027-02-08T09:01:00+00:00",
        end: "2027-02-08T12:20:00+01:00",
        startTimeZone: "Europe/London",
        endTimeZone: "Europe/Paris",
        timesLines: [
          "Departs 09:01 London time · Arrives 12:20 Paris time",
          "On the calendar (Toronto time): 04:01 – 06:20",
        ],
        flagged: false,
      },
    ],
  },
  {
    id: "meeting-no-zone",
    scenario: 'Meeting at "3pm" with no zone and no place: flagged, never guessed silently',
    email: {
      ...FORWARDER,
      subject: "Call with the review panel",
      body: "Hi, please add a call with the review panel on Tuesday 16 February 2027, 3–4pm. Thanks!",
    },
    modelReply: {
      calendar: "personal",
      events: [
        {
          summary: "Call with the review panel",
          start: "2027-02-16T15:00:00",
          end: "2027-02-16T16:00:00",
          allDay: false,
          description: null,
          location: null,
          startTimeZone: null,
          endTimeZone: null,
          ...NO_FLIGHT,
          statedTimeZone: null,
        },
      ],
    },
    expected: [
      {
        summary: "Call with the review panel",
        start: "2027-02-16T15:00:00-05:00",
        end: "2027-02-16T16:00:00-05:00",
        startTimeZone: "America/Toronto",
        endTimeZone: "America/Toronto",
        timesLines: [],
        flagged: true,
      },
    ],
  },
  {
    id: "meeting-cet",
    scenario: 'Meeting at "3pm CET": read in Central European time, both clocks shown',
    email: {
      ...FORWARDER,
      subject: "ETH group call",
      body: "Please add the ETH group call on Wednesday 10 February 2027 at 3pm CET, one hour.",
    },
    modelReply: {
      calendar: "personal",
      events: [
        {
          summary: "ETH group call",
          start: "2027-02-10T15:00:00",
          end: "2027-02-10T16:00:00",
          allDay: false,
          description: null,
          location: null,
          startTimeZone: null,
          endTimeZone: null,
          ...NO_FLIGHT,
          statedTimeZone: "CET",
        },
      ],
    },
    expected: [
      {
        summary: "ETH group call",
        start: "2027-02-10T15:00:00+01:00",
        end: "2027-02-10T16:00:00+01:00",
        startTimeZone: "Europe/Berlin",
        endTimeZone: "Europe/Berlin",
        timesLines: [
          "Starts 15:00 Berlin time · Ends 16:00 Berlin time",
          "On the calendar (Toronto time): 09:00 – 10:00",
        ],
        flagged: false,
      },
    ],
  },
];
