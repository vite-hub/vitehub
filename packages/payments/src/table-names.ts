/** The schema key of `paymentsSchema` and its SQL name, apart from Drizzle so the Vite plugin loads no Drizzle. */
export const paymentsTableNames: Readonly<Record<string, string>> = {
  payments: "vitehub_payments",
  paymentSessions: "vitehub_payment_sessions",
}
