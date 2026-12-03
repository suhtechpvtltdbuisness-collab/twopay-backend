import { z } from 'zod';
import { defineRoute } from '../../docs/route.js';

const TAG = 'B2C Content';

// Static for now. Move to the database when administrators need to edit it.
const DESTINATIONS = ['Goa', 'Jaipur', 'Kerala', 'Manali', 'Kashmir', 'Mumbai'];
const FAQS = [
  { question: 'How do I book a flight?', answer: 'Choose your cities and date, pick a flight, add travellers and continue to payment.' },
  { question: 'How can I book a bus ticket?', answer: 'Search your route, choose a bus and seat, then confirm boarding and passenger details.' },
  { question: 'How can I track my booking?', answer: 'Open My Bookings in your account.' },
  { question: 'How can I request a refund?', answer: 'Open your booking and choose Cancellation & refund. Eligibility depends on the fare policy.' },
];

export function contentRoutes() {
  return [
    defineRoute({
      method: 'get',
      path: '/b2c/content/destinations',
      tag: TAG,
      summary: 'Popular destinations',
      success: { data: z.array(z.string()) },
      handler: async () => ({ data: DESTINATIONS }),
    }),
    defineRoute({
      method: 'get',
      path: '/b2c/content/faqs',
      tag: TAG,
      summary: 'FAQs',
      description: 'Terms, privacy and refund policy text stays in the frontend until legal text is supplied.',
      success: { data: z.array(z.object({ question: z.string(), answer: z.string() })) },
      handler: async () => ({ data: FAQS }),
    }),
  ];
}
