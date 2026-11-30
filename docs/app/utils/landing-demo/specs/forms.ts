// The forms landing demo. Ported from the landing preview (preview/demos/forms.js). Every lit line must be a line of
// its file, and each file must match the page's ::code-tree file of the same path (test/landing-demos.test.ts).
// A message with a wrong email gets 400 with the error of each field; a filled honeypot gets a fake 202 and is not stored.
import type { RuleSpec } from "../types";

const spec: RuleSpec = {
  "key": "forms",
  "type": "rule",
  "label": "Node · Database",
  "summary": "Ada's message gets 201. A wrong email gets 400 with the field error. A bot that fills the honeypot gets 202 and nothing is stored. vitehub forms list shows Ada's message.",
  "files": [
    {
      "path": "shared/schemas.ts",
      "code": "import * as v from 'valibot'\n\nexport const ContactSchema = v.object({\n  email: v.pipe(v.string(), v.email()),\n  message: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(5000)),\n})"
    },
    {
      "path": "server/forms/contact.ts",
      "code": "import { defineForm } from 'vite-hub/forms'\nimport { ContactSchema } from '../../shared/schemas'\n\n// One file is one form, at POST /_vitehub/forms/contact\nexport default defineForm({\n  schema: ContactSchema,\n  notify: { email: { to: 'you@example.com', replyTo: 'email' } },\n})"
    }
  ],
  "code": [
    {
      "path": "shared/schemas.ts",
      "lines": [
        "email: v.pipe(v.string(), v.email()),",
        "message: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(5000)),"
      ]
    },
    {
      "path": "server/forms/contact.ts",
      "lines": [
        "schema: ContactSchema,",
        "notify: { email: { to: 'you@example.com', replyTo: 'email' } },"
      ]
    }
  ],
  "rows": [
    {
      "id": "ok",
      "req": "POST /_vitehub/forms/contact · ada@example.com",
      "status": "201",
      "tone": "ok",
      "verdict": "allow",
      "body": "{ \"id\": \"72838d15-…\" }"
    },
    {
      "id": "bad",
      "req": "POST /_vitehub/forms/contact · email: \"ada@\"",
      "status": "400",
      "tone": "err",
      "verdict": "deny",
      "body": "path: [\"email\"] · Invalid email: Received \"ada@\""
    },
    {
      "id": "bot",
      "req": "POST /_vitehub/forms/contact · website filled",
      "status": "202",
      "verdict": "deny",
      "body": "fake success · not stored"
    },
    {
      "id": "list",
      "req": "vitehub forms list --status open",
      "status": "open",
      "tone": "ok",
      "verdict": "allow",
      "body": "72838d15-…  contact  open  I want to build a shop."
    }
  ],
  "steps": [
    {
      "at": 300,
      "line": [
        0,
        1,
        2,
        3
      ],
      "show": "ok",
      "hot": "ok"
    },
    {
      "at": 1500,
      "line": 0,
      "show": "bad",
      "hot": "bad"
    },
    {
      "at": 2700,
      "line": 2,
      "show": "bot",
      "hot": "bot"
    },
    {
      "at": 3900,
      "show": "list",
      "hot": "list"
    }
  ],
  "hosts": [
    [
      "Node, Docker",
      "Database"
    ],
    [
      "Cloudflare",
      "Database"
    ],
    [
      "Vercel",
      "Database"
    ],
    [
      "Netlify",
      "Database"
    ]
  ],
  "off": []
};

export default spec;
