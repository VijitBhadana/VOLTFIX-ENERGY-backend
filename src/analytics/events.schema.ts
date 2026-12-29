import { z } from 'zod';

// Every event name the frontend may send (frontend/lib/analytics.js → track()).
// A new event in the frontend must be added here, or it is rejected with 400.
export const EVENT_NAMES = [
  'pageview',
  'cta_click',
  'nav_click',
  'outbound_click',
  'booking_started',
  'booking_submitted',
  'booking_failed',
  'electrician_started',
  'electrician_applied',
  'electrician_failed',
  'calculator_started',
  'calculator_completed',
  'calculator_failed',
  'calculator_book_click',
  'compare_sort',
  'compare_select',
  'compare_table_viewed',
  'quote_click',
  'location_search',
  'service_search',
  'booking_lookup',
  'sign_up_started',
  'sign_up',
  'login',
  'password_reset',
  'contact_submitted',
  'consent_choice',
  'web_vital',
  'js_error',
] as const;

const propValue = z.union([z.string().max(200), z.number(), z.boolean()]);

export const eventsSchema = z
  .object({
    events: z
      .array(
        z.object({
          name: z.enum(EVENT_NAMES, { error: 'Unknown event' }),
          path: z.string().max(200).startsWith('/'),
          sid: z.string().regex(/^[a-z0-9]{6,32}$/),
          ts: z.number().int().optional(),
          props: z.record(z.string().max(40), propValue).optional().default({}),
        }),
      )
      .min(1)
      .max(20),
  })
  .refine((v) => v.events.every((e) => Object.keys(e.props).length <= 12), 'Too many properties');
export type EventsInput = z.output<typeof eventsSchema>;
