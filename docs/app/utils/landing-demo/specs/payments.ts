import type { RuleSpec } from "../types";

const spec: RuleSpec = {
  "key": "payments",
  "type": "rule",
  "label": "Node · Stripe",
  "summary": "The buyer pays at Stripe Checkout. Stripe sends the same paid event twice, and onPaid runs once. A late expired event leaves the order fulfilled.",
  "files": [
    {
      "path": "server/payments.ts",
      "code": "import { definePayments, stripe } from 'vite-hub/payments'\n\nexport default definePayments({\n  provider: stripe(),\n  async onPaid(order) {\n    await sendDownloadLink(order.email, order.order)\n  },\n})"
    },
    {
      "path": "server/api/buy.post.ts",
      "code": "import { payments } from 'vite-hub/payments'\n\nexport default defineEventHandler(async () => {\n  const [error, checkout] = await payments.checkout({\n    order: 'order-42', amount: 1990, currency: 'eur', name: 'Printed book',\n    successUrl: 'https://shop.example/thanks', cancelUrl: 'https://shop.example/cart',\n  })\n  if (error) throw error\n  return checkout\n})"
    }
  ],
  "code": [
    {
      "path": "server/payments.ts",
      "lines": [
        "async onPaid(order) {",
        "  await sendDownloadLink(order.email, order.order)"
      ]
    },
    {
      "path": "server/api/buy.post.ts",
      "lines": [
        "const [error, checkout] = await payments.checkout({",
        "  order: 'order-42', amount: 1990, currency: 'eur', name: 'Printed book',"
      ]
    }
  ],
  "rows": [
    {
      "id": "checkout",
      "req": "POST /api/buy",
      "status": "200",
      "tone": "ok",
      "verdict": "allow",
      "body": "{ \"url\": \"https://checkout.stripe.com/…\", \"session\": \"cs_…\" }"
    },
    {
      "id": "paid",
      "req": "POST /_vitehub/payments/webhook · checkout.session.completed",
      "status": "200",
      "tone": "ok",
      "verdict": "allow",
      "body": "onPaid runs · order-42 fulfilled"
    },
    {
      "id": "repeat",
      "req": "POST /_vitehub/payments/webhook · the same event again",
      "status": "200",
      "verdict": "deny",
      "body": "duplicate · onPaid does not run again"
    },
    {
      "id": "late",
      "req": "POST /_vitehub/payments/webhook · checkout.session.expired",
      "status": "200",
      "verdict": "deny",
      "body": "order-42 stays fulfilled"
    }
  ],
  "primaryFiles": {
    "paid": "server/payments.ts"
  },
  "steps": [
    {
      "line": [2, 3],
      "show": "checkout",
      "hot": "checkout"
    },
    {
      "line": [0, 1],
      "show": "paid",
      "hot": "paid"
    },
    {
      "line": 0,
      "show": "repeat",
      "hot": "repeat"
    },
    {
      "show": "late",
      "hot": "late"
    }
  ],
  "hosts": [
    ["Node, Docker", "Database"],
    ["Cloudflare", "Database"],
    ["Vercel", "Database"],
    ["Netlify", "Database"]
  ],
  "off": []
};

export default spec;
