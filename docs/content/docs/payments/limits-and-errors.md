---
title: Payments limits and errors
description: Know what Payments does not do, how it handles repeated and late events, and which errors it returns.
navigation.title: Limits and errors
navigation.order: 6
icon: i-lucide-circle-alert
---

## Limitations

- Payments takes one-time payments with Stripe Checkout. It has no subscriptions, invoices, or refund call. Refund in Stripe. A `charge.refunded` event records the refunded amount, and a full refund sets the status to `refunded`.
- One order has one amount and one currency. To change them, use a new order id.
- ViteHub does not compare the paid amount with the order amount. A discount or an order that needs no payment still completes. Read `order.amount` in `onPaid`.

## Repeated and late events

- A repeated paid event does not run `onPaid` again.
- An `expired` or `async_payment_failed` event changes only an open order with that session. A late one leaves a paid order as it is.
- An event for a session that ViteHub did not open answers 200 and changes nothing.

## Errors

Each runtime error has a code and a fix. See [Payments diagnostics](/docs/payments/diagnostics). When the `vitehub_payments` table is missing, `PAYMENTS_STORE_FAILED` asks you to run `vitehub database generate` and apply the migration.
