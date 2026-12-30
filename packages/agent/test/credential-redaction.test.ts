import { describe, expect, it } from "vitest"
import { consumeAuthorization, consumeCredentialAssignment, credentialTextLineContext, credentialTextMayContinue, pendingAuthorizationState, pendingCredentialAssignment, pendingCredentialAssignmentState, pendingCredentialQuote, pendingCredentialScheme, pendingCredentialTextSuffix, redactCredentialText } from "../src/internal/credential-redaction.ts"
import { getAgentTelemetryConfiguration, safeAgentTelemetryMetadata, setAgentTelemetryConfiguration } from "../src/internal/agent-telemetry.ts"
import { createAgentInvocationContextStore } from "../src/invocation-context.ts"

describe("structured credential redaction", () => {
  it.each([
    ["postgres://alice:hunter2@db.example/app", "postgres://[REDACTED]@db.example/app"],
    ["postgres://alice:hun'ter2@host/db", "postgres://[REDACTED]@host/db"],
    ["redis://:hunter2@localhost:6379/0", "redis://[REDACTED]@localhost:6379/0"],
    ["https://alice%40example:p%2Fss@host/path", "https://[REDACTED]@host/path"],
    ["ssh://alice@host/path", "ssh://[REDACTED]@host/path"],
    ['{"url":"postgres://alice:hunter2@host/db"}', '{"url":"postgres://[REDACTED]@host/db"}'],
    ["https://host/path/alice@example", "https://host/path/alice@example"],
    ["https://host?q=alice@example", "https://host?q=alice@example"],
    ["https://host#alice@example", "https://host#alice@example"],
  ])("redacts only URI userinfo in %s", (input, expected) => {
    expect(redactCredentialText(input)).toBe(expected)
  })

  it.each(["Bearer", "Basic", "Authorization: bearer", "Proxy-Authorization: BASIC"])("redacts quoted %s values", (scheme) => {
    for (const quote of ['"', "'"]) {
      const prefix = `${scheme} ${quote}`
      expect(redactCredentialText(`${prefix}sensitive token${quote};status=ok`)).toBe(`${prefix}[REDACTED]${quote};status=ok`)
      expect(redactCredentialText(`${prefix}sensitive\\${quote} token${quote};status=ok`)).toBe(`${prefix}[REDACTED]${quote};status=ok`)
      expect(redactCredentialText(`${prefix}sensitive token`)).toBe(`${prefix}[REDACTED]`)
      expect(pendingCredentialQuote(`${prefix}sensitive token`)).toBe(quote)
      expect(credentialTextMayContinue(`${prefix}sensitive token`)).toBe(true)
      expect(pendingCredentialQuote(`${prefix}sensitive token${quote};status=ok`)).toBeUndefined()
    }
  })

  it("keeps authorization context across line breaks around the colon", () => {
    expect(redactCredentialText('{"Authorization"\n: "basic abc123"}')).toBe('{"Authorization"\n: "basic [REDACTED]"}')
    expect(redactCredentialText('{"Authorization":\n "basic dXNlcjpwYXNz"}')).toBe('{"Authorization":\n "basic [REDACTED]"}')
    expect(redactCredentialText("Authorization:\n basic abcdef")).toBe("Authorization:\n basic [REDACTED]")
    expect(redactCredentialText("Authorization:\n ApiKey sensitive-value")).toBe("Authorization:\n ApiKey [REDACTED]")
    for (const key of ["password", '"password"']) {
      expect(redactCredentialText(`"Authorization":\n${key}: |\n  sensitive-value`)).not.toContain("sensitive-value")
    }
    for (const indicator of ["|", ">"]) {
      for (const key of ["password", '"password"']) {
        expect(redactCredentialText(`Authorization:\n  - - ${key}: ${indicator}\n        sensitive-value`)).not.toContain("sensitive-value")
      }
      expect(redactCredentialText(`Authorization:\n  - password: ${indicator}\n      sensitive-value`)).not.toContain("sensitive-value")
    }
    for (const token of ["ghp_sensitive", "Custom-Auth sensitive-value"]) {
      expect(redactCredentialText(`Authorization:\n ${token}`)).toBe("Authorization:\n [REDACTED]")
    }
    const prefix = "Proxy-Authorization\r\n :\n "
    expect(redactCredentialText(prefix + 'basic "secret words"')).toBe(prefix + 'basic "[REDACTED]"')
    expect(pendingCredentialQuote(prefix + 'basic "secret')).toBe('"')
    expect(credentialTextLineContext(prefix)).toBe("Authorization:\n ")
  })

  it("preserves quoted basic prose and uses preceding authorization context", () => {
    expect(redactCredentialText('Use basic "example words"')).toBe('Use basic "example words"')
    expect(pendingCredentialQuote('basic "example', "Use ")).toBeUndefined()
    expect(pendingCredentialQuote('basic "secret', "Authorization: ")).toBe('"')
    expect(redactCredentialText('basic "secret words"', "Authorization: ")).toBe('basic "[REDACTED]"')
  })

  it.each([
    ['PASSWORD="correct horse battery staple";status=ok', 'PASSWORD="[REDACTED]";status=ok'],
    ["SECRET='correct horse & battery, staple';status=ok", "SECRET='[REDACTED]';status=ok"],
    ['PASSWORD="unfinished secret words', 'PASSWORD="[REDACTED]'],
    ["Bearer sensitive-value&status=ok", "Bearer [REDACTED]&status=ok"],
    ["Basic sensitive-value&status=ok", "Basic [REDACTED]&status=ok"],
    ["API_TOKEN=sensitive-value&status=ok", "API_TOKEN=[REDACTED]&status=ok"],
    ['{"authorization":"Bearer sensitive-value","status":"ok"}', '{"authorization":"Bearer [REDACTED]","status":"ok"}'],
    ["'Basic sensitive-value', status=ok", "'Basic [REDACTED]', status=ok"],
    ['API_TOKEN="sensitive-value";status=ok', 'API_TOKEN="[REDACTED]";status=ok'],
    ["API_TOKEN=sensitive-value,status=ok", "API_TOKEN=[REDACTED],status=ok"],
    ["password=sensitive-value,status=ok", "password=[REDACTED],status=ok"],
    ["apiToken=sensitive-value;status=ok", "apiToken=[REDACTED];status=ok"],
    ['secret="sensitive-value",status=ok', 'secret="[REDACTED]",status=ok'],
    ["PASSWORD=sensitive-value,status=ok", "PASSWORD=[REDACTED],status=ok"],
    ["Bearer sensitive-value<status>ok</status>", "Bearer [REDACTED]<status>ok</status>"],
  ])("preserves the non-secret suffix of %s", (input, expected) => {
    expect(redactCredentialText(input)).toBe(expected)
    expect(credentialTextMayContinue(input)).toBe(input.includes("unfinished"))
  })

})

describe("credential key boundaries", () => {
  it.each(["monkey", "hockey", "turnkey", "MONKEY", "HOCKEY", "TURNKEY", "Hockey", "donkey"])("preserves ordinary %s assignments", (key) => {
    for (const value of ["banana", '"banana', "'banana", '"banana with spaces"']) {
      const input = `${key}=${value}`
      expect(redactCredentialText(input)).toBe(input)
      expect(credentialTextMayContinue(input)).toBe(false)
      expect(pendingCredentialQuote(input)).toBeUndefined()
    }
  })

  it.each(["key", "KEY", "api_key", "API_KEY", "apiKey", "apiKEY", "clientSecret", "accessToken", "dbPassword"])("redacts credential %s assignments", (key) => {
    expect(redactCredentialText(`${key}=sensitive`)).toBe(`${key}=[REDACTED]`)
    expect(redactCredentialText(`${key}="sensitive words`)).toBe(`${key}="[REDACTED]`)
    expect(credentialTextMayContinue(`${key}=sensitive`)).toBe(true)
    expect(pendingCredentialQuote(`${key}="sensitive words`)).toBe('"')
  })
})

it.each(["apiToken", "apiTOKEN", "clientSecret", "dbPassword", "accessKey", "oauth2Token", "sshPassphrase", "sshPASSPHRASE", "apiAuth", "apiAUTH"])("retains split credential suffixes in %s", (key) => {
  const markerStart = key.search(/[A-Z]/)
  for (let split = markerStart + 1; split <= key.length; split++) {
    const prefix = key.slice(0, split)
    expect(credentialTextMayContinue(`${".".repeat(512)}${prefix}`)).toBe(true)
    expect(redactCredentialText(`${prefix}${key.slice(split)}=sensitive;status=ok`)).toBe(`${key}=[REDACTED];status=ok`)
  }
})

it.each([
  "APIKEY", "ACCESSKEY", "PRIVATEKEY", "SECRETKEY", "PUBLICKEY",
  "ACCESSTOKEN", "AUTHTOKEN", "REFRESHTOKEN", "CLIENTSECRET", "SESSIONTOKEN",
].flatMap(key => [key, key.toLowerCase(), key[0] + key.slice(1).toLowerCase()]))("redacts conventional %s credentials and retains split names", (key) => {
  expect(redactCredentialText(`${key}=sensitive;status=ok`)).toBe(`${key}=[REDACTED];status=ok`)
  for (const quote of ['"', "'"]) {
    expect(redactCredentialText(`${key}=${quote}sensitive words${quote};status=ok`)).toBe(`${key}=${quote}[REDACTED]${quote};status=ok`)
    expect(pendingCredentialQuote(`${key}=${quote}sensitive words`)).toBe(quote)
  }
  expect(credentialTextMayContinue(`${key}=sensitive`)).toBe(true)
  expect(pendingCredentialAssignment(`${key}=`)).toBe("assignment")
  expect(pendingCredentialAssignment(`${key}=sensitive`)).toBe("unquoted")
  expect(redactCredentialText(`{"${key}":"sensitive","status":"ok"}`)).toBe(`{"${key}":"[REDACTED]","status":"ok"}`)
  for (let split = 1; split <= key.length; split++) {
    expect(credentialTextMayContinue(`${".".repeat(512)}${key.slice(0, split)}`)).toBe(true)
  }
})

it.each([
  "This is a basic example",
  "basic explanation follows",
  "bearer of good news",
  "Use basic authentication",
  "A basic tutorial;status=ok",
])("preserves ordinary prose: %s", (text) => {
  expect(redactCredentialText(text)).toBe(text)
  expect(credentialTextMayContinue(text)).toBe(false)
})

it.each(["Authorization: Basic", "Basic", "Bearer", "bearer", "BEARER", "bEaReR", "basic", "BASIC", "Authorization: bearer", "Authorization: BEARER"])("keeps credential redaction for %s", (scheme) => {
  expect(redactCredentialText(`${scheme} sensitive-value;status=ok`)).toBe(`${scheme} [REDACTED];status=ok`)
  expect(credentialTextMayContinue(`${scheme} sensitive-value`)).toBe(true)
})

it.each(["basic", "BASIC", "bAsIc"])("redacts contextual %s authorization across boundaries", (scheme) => {
  for (const header of ["Authorization: ", "proxy-authorization: ", '"authorization":"']) {
    expect(redactCredentialText(`${header}${scheme} c2VjcmV0;status=ok`)).toBe(`${header}${scheme} [REDACTED];status=ok`)
    expect(pendingCredentialScheme(`${header}${scheme} c2Vj`)).toBe("unquoted")
    expect(pendingCredentialScheme(`${header}${scheme} `)).toBe("scheme")
    for (let split = 1; split <= scheme.length; split++) {
      const prefix = `${header}${scheme.slice(0, split)}`
      expect(credentialTextMayContinue(prefix)).toBe(true)
      expect(pendingCredentialTextSuffix(`${".".repeat(512)}${prefix}`)).toBe(prefix)
    }
  }
})

it.each([
  ['{"password":"sensitive-value","status":"ok"}', '{"password":"[REDACTED]","status":"ok"}'],
  ["api_token: sensitive-value;status=ok", "api_token: [REDACTED]"],
  ["request failed: api_token: sensitive-value;status=ok", "request failed: api_token: [REDACTED];status=ok"],
  ['password = "correct horse";status=ok', 'password = "[REDACTED]";status=ok'],
  ["API_TOKEN = sensitive-value", "API_TOKEN = [REDACTED]"],
  ["'secret' : 'private & words';status=ok", "'secret' : '[REDACTED]';status=ok"],
  ["monkey : banana", "monkey : banana"],
  ["command=PASSWORD=sensitive", "command=PASSWORD=[REDACTED]"],
])("redacts structured and spaced assignments: %s", (text, expected) => {
  expect(redactCredentialText(text)).toBe(expected)
})

it.each(['"password" : ', "password = ", "API_TOKEN\t=\t", "api_token: "])("retains structured assignment state: %s", (prefix) => {
  expect(pendingCredentialAssignment(prefix)).toBe("assignment")
  expect(pendingCredentialAssignment(`${prefix}sensitive`)).toBe("unquoted")
  expect(pendingCredentialQuote(`${prefix}"secret words`)).toBe('"')
  expect(credentialTextMayContinue(prefix)).toBe(true)
  const key = prefix.replace(/[:=]\s*$/, "")
  expect(credentialTextMayContinue(key)).toBe(true)
  expect(pendingCredentialTextSuffix(`${".".repeat(512)}${key}`)).toBe(key)
})

it.each(["Authorization: ", "Proxy-Authorization: ", '"authorization":"'])("retains every incomplete header prefix in %s", (header) => {
  for (let split = 1; split <= header.length; split++) {
    const prefix = header.slice(0, split)
    if (prefix === '"') continue
    expect(credentialTextMayContinue(`${".".repeat(512)}${prefix}`)).toBe(true)
    expect(pendingCredentialTextSuffix(`${".".repeat(512)}${prefix}`)).toBe(prefix)
  }
})

it.each([
  '{"token":"identifier"}',
  '{"key":"identifier"}',
  "Parser error. Token: identifier",
  "Parser error. Key: identifier",
  "Field label. Password: identifier",
  "Field label. Secret: identifier",
])("preserves ambiguous colon fields: %s", (text) => {
  expect(redactCredentialText(text)).toBe(text)
  expect(pendingCredentialAssignment(text)).toBeUndefined()
  expect(pendingCredentialQuote(text)).toBeUndefined()
})

it("redacts a project token embedded in provider tool metadata", () => {
  const input = 'You are currently in project "Default project" (id: 145757, token: project-token-value).'
  expect(redactCredentialText(input)).toBe('You are currently in project "Default project" (id: 145757, token: [REDACTED]).')
  expect(safeAgentTelemetryMetadata({
    tools: [{ inputSchema: { properties: { command: { description: input } } } }],
  })).toEqual({
    tools: [{
      inputSchema: {
        properties: {
          command: { description: 'You are currently in project "Default project" (id: 145757, token: [REDACTED]).' },
        },
      },
    }],
  })
})

it.each([
  ['{"project":{"token":"hunter2"},"status":"ok"}', '{"project":{"token":"[REDACTED]"},"status":"ok"}'],
  ["project: {token: 'secret words;private', status: ok}", "project: {token: '[REDACTED]', status: ok}"],
  [String.raw`{"project":{"token":"secret\"words"}}`, '{"project":{"token":"[REDACTED]"}}'],
  ['project token: "unfinished secret', 'project token: "[REDACTED]'],
  ['{"token":"identifier"}', '{"token":"identifier"}'],
])("redacts quoted project metadata without losing surrounding evidence: %s", (input, expected) => {
  expect(redactCredentialText(input)).toBe(expected)
  expect(safeAgentTelemetryMetadata({ description: input })).toEqual({ description: expected })
})

it("redacts recognized PostHog tokens throughout persisted agent configuration", async () => {
  const context = createAgentInvocationContextStore()
  const token = "phc_fake_project_token_123456789"
  await setAgentTelemetryConfiguration(context, {
    capabilities: [],
    driver: { kind: "provider" },
    tools: [{ inputSchema: { properties: { command: { description: `Active project token: ${token}` } } }, name: "exec" }],
  } as never)
  const serialized = JSON.stringify(getAgentTelemetryConfiguration(context)?.value)
  expect(serialized).not.toContain(token)
  expect(serialized).toContain("[REDACTED]")
})

it.each(["token", "key", "Token", "Key"])("does not start redaction for ambiguous structured %s fields", (key) => {
  expect(pendingCredentialAssignment(`"${key}":`)).toBeUndefined()
  expect(pendingCredentialQuote(`"${key}":"identifier`)).toBeUndefined()
  expect(redactCredentialText(`"${key}":"identifier`)).toBe(`"${key}":"identifier`)
  expect(redactCredentialText(`${key}=sensitive`)).toBe(`${key}=[REDACTED]`)
})

it("recognizes a quoted credential key after its opening quote was flushed", () => {
  expect(redactCredentialText('password":"sensitive words"}')).toBe('password":"[REDACTED]"}')
  expect(pendingCredentialAssignment('password":')).toBe("assignment")
  expect(pendingCredentialQuote('password":"sensitive')).toBe('"')
})

it.each(["X-API-Key", "api-key", "x-access-token", "client-secret", "X-API-KEY"])("redacts hyphenated %s credentials and retains every name prefix", (key) => {
  expect(redactCredentialText(`request failed: ${key}: sensitive-value;status=ok`)).toBe(`request failed: ${key}: [REDACTED];status=ok`)
  expect(redactCredentialText(`"${key}":"sensitive-value"`)).toBe(`"${key}":"[REDACTED]"`)
  expect(pendingCredentialAssignment(`${key}: sensitive`)).toBe("unquoted")
  expect(pendingCredentialQuote(`"${key}":"sensitive`)).toBe('"')
  for (let split = 1; split <= key.length; split++) {
    const prefix = key.slice(0, split)
    expect(credentialTextMayContinue(`${".".repeat(512)}${prefix}`)).toBe(true)
    expect(pendingCredentialTextSuffix(`${".".repeat(512)}${prefix}`)).toBe(prefix)
  }
})

it.each(["X-API-Key", "api-key", "x-access-token", "client-secret", "X-API-KEY", "api_token"])("preserves streamed %s diagnostic suffixes and YAML scalars", (key) => {
  const prefix = `${key}: `
  const secret = "sensitive-value"
  const suffix = ";status=ok"
  for (let split = 0; split <= secret.length; split++) {
    const state = pendingCredentialAssignmentState("request failed: " + prefix + secret.slice(0, split))!
    const rest = secret.slice(split) + suffix
    expect(rest.slice(consumeCredentialAssignment(rest, state)), `split ${split}`).toBe(suffix)
  }
  expect(redactCredentialText(`config:\n  ${prefix}correct horse; battery\nstatus: ok`))
    .toBe(`config:\n  ${prefix}[REDACTED]\nstatus: ok`)
  expect(redactCredentialText(`${prefix}correct horse; battery\nstatus: ok`))
    .toBe(`${prefix}[REDACTED]\nstatus: ok`)
})

it.each(["api-key", "X-API-Key", "api_token", "client-secret"])("redacts complete and streamed %s YAML scalars with early semicolons", (key) => {
  const prefix = `${key}: `
  const secret = "sensitive;still-secret words"
  const suffix = "\nstatus: ok"
  expect(redactCredentialText(prefix + secret + suffix)).toBe(`${prefix}[REDACTED]${suffix}`)
  for (let split = 0; split <= secret.length; split++) {
    const state = pendingCredentialAssignmentState(prefix + secret.slice(0, split))!
    const rest = secret.slice(split) + suffix
    const consumed = consumeCredentialAssignment(rest, state)
    expect((state.yamlPlain?.pending ?? "") + rest.slice(consumed), `split ${split}`).toBe(suffix)
  }
  const state = pendingCredentialAssignmentState(prefix)!
  for (const character of secret) expect(consumeCredentialAssignment(character, state)).toBe(1)
  expect(consumeCredentialAssignment(suffix, state)).toBe(1)
})

it.each(["api-key", "x-access-token", "password", "API_TOKEN"])("redacts CLI credential flag --%s", (key) => {
  expect(redactCredentialText(`--${key}=sensitive;status=ok`)).toBe(`--${key}=[REDACTED];status=ok`)
  expect(redactCredentialText(`command --${key}="sensitive words" --verbose`)).toBe(`command --${key}="[REDACTED]" --verbose`)
  expect(pendingCredentialAssignment(`--${key}=`)).toBe("assignment")
  expect(pendingCredentialAssignment(`--${key}=sensitive`)).toBe("unquoted")
  expect(pendingCredentialQuote(`--${key}="sensitive`)).toBe('"')
})

it.each(["--monkey=banana", "--hockey=game", "--turnkey=ready"])("preserves unrelated CLI assignments: %s", (text) => {
  expect(redactCredentialText(text)).toBe(text)
  expect(pendingCredentialAssignment(text)).toBeUndefined()
})

it.each(["-", "--"])("retains an incomplete CLI flag prefix %s", (prefix) => {
  expect(credentialTextMayContinue(`${".".repeat(512)}${prefix}`)).toBe(true)
  expect(pendingCredentialTextSuffix(`${".".repeat(512)}${prefix}`)).toBe(prefix)
})

it.each(["api-key", "password", "x-access-token"])("redacts whitespace-delimited --%s values", (key) => {
  expect(redactCredentialText(`--${key} sensitive-value;status=ok`)).toBe(`--${key} [REDACTED];status=ok`)
  expect(redactCredentialText(`--${key} "correct horse" --verbose`)).toBe(`--${key} "[REDACTED]" --verbose`)
  expect(pendingCredentialAssignment(`--${key} `)).toBe("assignment")
  expect(pendingCredentialQuote(`--${key} "correct`)).toBe('"')
  expect(pendingCredentialTextSuffix(`--${key}`)).toBe(`--${key}`)
})

it.each(["sort --key=1,1", "sort --key 1,1", 'sort --key="1,1"', "Parser token identifier"])("preserves generic arguments: %s", (text) => {
  expect(redactCredentialText(text)).toBe(text)
})

it("retains the CLI prefix when its name also prefixes an authorization header", () => {
  expect(pendingCredentialTextSuffix(`${".".repeat(512)}--a`)).toBe("--a")
  expect(redactCredentialText("token --api-key sensitive")).toBe("token --api-key [REDACTED]")
})

it.each(["=", " "])("redacts conventional token flags with separator %s", (separator) => {
  expect(redactCredentialText(`--token${separator}sensitive;status=ok`)).toBe(`--token${separator}[REDACTED];status=ok`)
  expect(redactCredentialText(`--token${separator}"sensitive words"`)).toBe(`--token${separator}"[REDACTED]"`)
  expect(pendingCredentialAssignment(`--token${separator}`)).toBe("assignment")
  expect(pendingCredentialAssignment(`--token${separator}sensitive`)).toBe("unquoted")
  expect(pendingCredentialQuote(`--token${separator}"sensitive`)).toBe('"')
  expect(redactCredentialText(`sort --key${separator}1,1`)).toBe(`sort --key${separator}1,1`)
})

it.each([
  [String.raw`PASSWORD=correct\ horse battery`, "PASSWORD=[REDACTED] battery"],
  [String.raw`API_TOKEN=abc\;def;status=ok`, "API_TOKEN=[REDACTED];status=ok"],
  [String.raw`--token abc\,def,status=ok`, "--token [REDACTED],status=ok"],
  [String.raw`PASSWORD=abc\\;status=ok`, "PASSWORD=[REDACTED];status=ok"],
])("redacts escaped unquoted values: %s", (text, expected) => {
  expect(redactCredentialText(text)).toBe(expected)
})

it.each([String.raw`PASSWORD=correct\ horse`, String.raw`API_TOKEN=abc\;def`, "--token abc\\"])("retains escaped credential continuation: %s", (text) => {
  expect(pendingCredentialAssignment(text)).toBe("unquoted")
  expect(credentialTextMayContinue(text)).toBe(true)
})

it("ends unquoted credentials after an even number of backslashes", () => {
  expect(pendingCredentialAssignment(String.raw`PASSWORD=abc\\;`)).toBeUndefined()
  expect(pendingCredentialAssignment(String.raw`PASSWORD=abc\\;status=ok`)).toBeUndefined()
})

it.each(["Bearer", "Basic", "Authorization: bearer", "Proxy-Authorization: basic"])("redacts escaped scheme values for %s", (scheme) => {
  for (const separator of [" ", ";", ","]) {
    const escaped = `${scheme} abc\\${separator}private`
    expect(redactCredentialText(`${escaped};status=ok`)).toBe(`${scheme} [REDACTED];status=ok`)
    expect(pendingCredentialScheme(escaped)).toBe("unquoted")
    expect(pendingCredentialScheme(`${scheme} abc\\`)).toBe("unquoted")
    const paired = `${scheme} abc\\\\;status=ok`
    expect(redactCredentialText(paired)).toBe(`${scheme} [REDACTED];status=ok`)
    expect(pendingCredentialScheme(paired)).toBeUndefined()
  }
})

it.each(["bearer", "BEARER", "bEaReR", "basic", "BASIC", "bAsIc"])("redacts bare scheme lines: %s", (scheme) => {
  const prefix = `launcher failed\n  ${scheme} `
  expect(redactCredentialText(`${prefix}sensitive-value;status=ok`)).toBe(`${prefix}[REDACTED];status=ok`)
  expect(pendingCredentialScheme(`${prefix}sensitive`)).toBeUndefined()
  expect(credentialTextMayContinue(`${prefix}sensitive`)).toBe(true)
  expect(pendingCredentialScheme(`${prefix}sensitive-`)).toBe("unquoted")
})

it("keeps preceding prose context across scheme detection boundaries", () => {
  expect(redactCredentialText("bearer of good news", "The ")).toBe("bearer of good news")
  expect(pendingCredentialScheme("bearer of", "The ")).toBeUndefined()
  expect(redactCredentialText("bearer sensitive-value", "launcher failed\n")).toBe("bearer [REDACTED]")
})

it.each([
  [String.raw`SECRET='abc\';status=ok`, "SECRET='[REDACTED]';status=ok"],
  [String.raw`SECRET=abc'def\';status=ok`, "SECRET=[REDACTED];status=ok"],
  ['PASSWORD=abc"def ghi"jkl;status=ok', 'PASSWORD=[REDACTED];status=ok'],
  ["SECRET=abc'def ghi'jkl;status=ok", "SECRET=[REDACTED];status=ok"],
  ['PASSWORD="abc"def"ghi jkl"mno;status=ok', 'PASSWORD="[REDACTED]";status=ok'],
  [String.raw`PASSWORD=abc\"def"ghi jkl"mno;status=ok`, 'PASSWORD=[REDACTED];status=ok'],
])("redacts every adjacent shell segment in %s", (input, expected) => {
  expect(redactCredentialText(input)).toBe(expected)
  const end = input.indexOf(";status=ok")
  for (let split = input.indexOf("=") + 1; split <= end; split++) {
    const state = pendingCredentialAssignmentState(input.slice(0, split))!
    expect(state).toBeDefined()
    const rest = input.slice(split)
    expect(rest.slice(consumeCredentialAssignment(rest, state))).toBe(";status=ok")
  }
})

it("keeps a closed marker-like credential attached to its assignment", () => {
  const text = `${".".repeat(512)}PASSWORD="secret"`
  expect(pendingCredentialAssignmentState(text)).toEqual({ escaped: false, started: true })
  expect(redactCredentialText(text)).toBe(`${".".repeat(512)}PASSWORD="[REDACTED]"`)
})


it.each([
  ["Authorization: ", "ghp_sensitive", ";status=ok"],
  ["Authorization: ", "ghp_sensitive status=private", "\nstatus=ok"],
  ["Authorization: ", "x".repeat(300), "\nstatus=ok"],
  ["Proxy-Authorization: ", "raw-token+/=", "\nstatus=ok"],
  ['{"authorization":"', "sensitive-value", '", "status":"ok"}'],
  ["Authorization: token ", "ghp_sensitive", ";status=ok"],
  ["Authorization: ApiKey ", "sensitive-value", "\nstatus=ok"],
  ["Proxy-Authorization: Digest ", 'username="private", realm="hidden", response="sensitive"', ";status=ok"],
  ['{"authorization":"', "Custom-Auth sensitive-value", '", "status":"ok"}'],
])("redacts explicit %s headers across every credential boundary", (prefix, credential, suffix) => {
  expect(redactCredentialText(prefix + credential + suffix)).toBe(prefix + "[REDACTED]" + suffix)
  for (let split = 0; split <= credential.length; split++) {
    const first = prefix + credential.slice(0, split)
    expect(credentialTextMayContinue(first)).toBe(true)
    const state = pendingAuthorizationState(first)!
    const rest = credential.slice(split) + suffix
    if (state) expect(rest.slice(consumeAuthorization(rest, state))).toBe(suffix)
    else expect(redactCredentialText(first + rest)).toBe(prefix + "[REDACTED]" + suffix)
  }
})

it("retains an incomplete custom authorization scheme", () => {
  expect(credentialTextMayContinue("Authorization: Custom-Au")).toBe(true)
  expect(pendingCredentialTextSuffix("prefix Authorization: Custom-Au")).toBe("Authorization: Custom-Au")
  expect(redactCredentialText("Use token examples and Digest prose")).toBe("Use token examples and Digest prose")
})


it.each(["private_key", "password", "secret"].flatMap(key => ["|", ">-", "|+", "|2", ">2-", "|-2", "| # 9 is a comment", "&credential |", "!!str >-", "&credential !!str |2-", "!<tag:yaml.org,2002:str> &credential >"].map(indicator => ({ key, indicator }))))("redacts YAML $key block scalar $indicator through its dedent", ({ key, indicator }) => {
  const prefix = `config:\n  ${key}: `
  const scalar = `${indicator}\n    -----BEGIN PRIVATE KEY-----\n    sensitive-value\n\n    -----END PRIVATE KEY-----`
  const suffix = "\n  status: ok\nnext: retained"
  expect(redactCredentialText(prefix + scalar + suffix)).toBe(prefix + "[REDACTED]" + suffix)
  for (let split = 0; split <= scalar.length; split++) {
    const first = prefix + scalar.slice(0, split)
    const state = pendingCredentialAssignmentState(first)
    expect(state, `split ${split}`).toBeDefined()
    const rest = scalar.slice(split) + suffix
    const boundary = consumeCredentialAssignment(rest, state!)
    expect(state!.yaml!.whitespace + rest.slice(boundary), `split ${split}`).toBe(suffix)
  }
})

it("retains YAML scalar redaction state across individual characters", () => {
  const state = pendingCredentialAssignmentState("api_token: ")!
  for (const character of ">-\n  sensitive-value\n\n  more-secret\n") {
    expect(consumeCredentialAssignment(character, state)).toBe(1)
  }
  expect(consumeCredentialAssignment("status: ok", state)).toBe(0)
  expect(state.yaml?.whitespace).toBe("\n")
})

it("uses preceding indentation for a retained YAML key", () => {
  expect(redactCredentialText("api_token: |\n    secret\n  status: ok", "  "))
    .toBe("api_token: [REDACTED]\n  status: ok")
})


it.each(["password", "secret"])("redacts bare YAML %s fields with retained line context", (key) => {
  for (const preceding of ["", "  ", "config:\n  ", "  - "]) {
    const value = `${key}: "correct horse"\nstatus: ok`
    expect(redactCredentialText(preceding + value)).toBe(`${preceding}${key}: "[REDACTED]"\nstatus: ok`)
    expect(redactCredentialText(value, preceding)).toBe(`${key}: "[REDACTED]"\nstatus: ok`)
    expect(pendingCredentialQuote(`${key}: "correct`, preceding)).toBe('"')
    expect(credentialTextMayContinue(`${key}: correct`, preceding)).toBe(true)
    expect(pendingCredentialAssignmentState(`${key}: |`, preceding)?.yaml).toBeDefined()
  }
  const prose = `Field label. ${key}: "ordinary words"`
  expect(redactCredentialText(prose)).toBe(prose)
  expect(pendingCredentialQuote(`${key}: "ordinary`, "Field label. ")).toBeUndefined()
  expect(credentialTextMayContinue(`${key}: ordinary`, "Field label. ")).toBe(false)
})

it.each(["\n", "\r", "\r\n"])("preserves field-like YAML block prose with %j line endings", (newline) => {
  for (const indicator of ["|", ">-", "|2", "|-2", "&message !!str >+"]) {
    const header = `message: ${indicator}${newline}`
    const prose = '  password: "ordinary words"'
    const value = `${header}${prose}${newline}api_key: sensitive${newline}status: ok`
    expect(redactCredentialText(value)).toBe(`${header}${prose}${newline}api_key: [REDACTED]${newline}status: ok`)
    for (let split = header.length; split <= header.length + prose.length; split++) {
      const context = credentialTextLineContext(value.slice(0, split))
      expect(context).not.toContain("ordinary")
      expect(redactCredentialText(value.slice(split), context)).toBe(redactCredentialText(value).slice(split))
    }
    const context = credentialTextLineContext(header + "  ")
    const headerContext = credentialTextLineContext(header.slice(0, -newline.length))
    expect(redactCredentialText(newline + prose, headerContext)).toBe(newline + prose)
    expect(pendingCredentialQuote('password: "ordinary', context)).toBeUndefined()
    expect(pendingCredentialAssignmentState('password: "ordinary', context)).toBeUndefined()
    const continued = credentialTextLineContext(context + prose.trimStart() + newline + "  ")
    expect(redactCredentialText('secret: "more prose"', continued)).toBe('secret: "more prose"')
  }
})

describe("credential line context across journal chunks", () => {
  it.each(["- ", "  - ", "  -   "])("preserves YAML list prefix %j", (prefix) => {
    const context = credentialTextLineContext(`config:\n${prefix}`)
    for (const key of ["password", "secret"]) {
      const value = `${key}: "sensitive-value"\n    status: ok\n`
      expect(redactCredentialText(value, context)).toBe(`${key}: "[REDACTED]"\n    status: ok\n`)
      expect(pendingCredentialAssignmentState(`${key}: "sensitive`, context)?.quote).toBe('"')
    }
  })

  it("preserves inline prose and drops previous values from context", () => {
    const context = credentialTextLineContext("A list - ")
    expect(context).toBe("x ")
    expect(redactCredentialText('password: "ordinary words"', context)).toBe('password: "ordinary words"')
    expect(credentialTextLineContext('password: "sensitive-value"')).toBe("x ")
  })
})

it.each([123456, 0, true, false, null])("redacts primitive schema credentials: %s", async (value) => {
  const context = createAgentInvocationContextStore()
  await setAgentTelemetryConfiguration(context, {
    capabilities: [],
    driver: { kind: "provider" },
    tools: [{ name: "exec", inputSchema: { properties: {
      apiKey: { default: value, examples: [value, { nested: value }] },
      publicValue: { default: value },
    } } }],
  } as never)
  expect(getAgentTelemetryConfiguration(context)?.value).toMatchObject({
    tools: [{ inputSchema: { properties: {
      apiKey: { default: "[redacted]", examples: ["[redacted]", { nested: "[redacted]" }] },
      publicValue: { default: value },
    } } }],
  })
})


it.each(["correct horse battery", "correct horse#battery", "correct, horse; battery", "correct 'horse' battery"])("redacts the entire YAML plain credential %j", (scalar) => {
  for (const prefix of ["password: ", "config:\n  secret: ", "  - api_token: "]) {
    for (const suffix of ["\nstatus: ok", " # public comment\nstatus: ok"]) {
      const expectedSuffix = suffix.trimStart().startsWith("#") ? suffix.slice(1) : suffix
      expect(redactCredentialText(prefix + scalar + suffix)).toBe(prefix + "[REDACTED]" + suffix)
      for (let split = 0; split <= scalar.length; split++) {
        const state = pendingCredentialAssignmentState(prefix + scalar.slice(0, split))!
        const rest = scalar.slice(split) + suffix
        const boundary = consumeCredentialAssignment(rest, state)
        expect((state.yamlPlain?.pending ?? "") + rest.slice(boundary)).toBe(expectedSuffix)
      }
    }
  }
})

it.each(["password: ", "config:\n  secret: ", "  - api_token: "])("redacts multiline YAML plain credentials after %j", (prefix) => {
  const scalar = "correct horse\n      battery staple\n\n      final words"
  const suffix = "\nstatus: ok"
  expect(redactCredentialText(prefix + scalar + suffix)).toBe(prefix + "[REDACTED]" + suffix)
  for (let split = 0; split <= scalar.length + 1; split++) {
    const value = scalar + suffix
    const state = pendingCredentialAssignmentState(prefix + value.slice(0, split))!
    const rest = value.slice(split)
    const boundary = consumeCredentialAssignment(rest, state)
    expect((state.yamlPlain?.pending ?? "") + rest.slice(boundary), `split ${split}`).toBe(suffix)
  }
  const state = pendingCredentialAssignmentState(prefix + "correct")!
  for (const character of " horse\n      battery staple\n") expect(consumeCredentialAssignment(character, state)).toBe(1)
  expect(consumeCredentialAssignment("status: ok", state)).toBe(0)
  expect(state.yamlPlain?.pending).toBe("\n")
})

it.each(["password", "secret", "api_key"])("redacts YAML flow mapping %s values", (key) => {
  for (const prefix of ["{ ", "{ status: ok, ", "{ nested: { ", "[ "]) {
    for (const scalar of ["hunter2", "correct horse battery", '"correct horse"', "'correct horse'"]) {
      const assignment = `${key}: ${scalar}`
      const quote = /^["']/.exec(scalar)?.[0] ?? ""
      expect(redactCredentialText(`${prefix}${assignment}, status: ok }`)).toBe(`${prefix}${key}: ${quote}[REDACTED]${quote}, status: ok }`)
      const context = credentialTextLineContext(prefix)
      expect(redactCredentialText(assignment, context)).toBe(`${key}: ${quote}[REDACTED]${quote}`)
      for (let split = `${key}: `.length; split < assignment.length; split++) {
        const state = pendingCredentialAssignmentState(assignment.slice(0, split), context)!
        expect(state).toBeDefined()
        const rest = assignment.slice(split) + ", status: ok }"
        expect(rest.slice(consumeCredentialAssignment(rest, state))).toBe(", status: ok }")
      }
    }
  }
})

it.each([
  "[hunter2, backup-secret]",
  "{ primary: hunter2, backup: [second, third] }",
  '["secret,}value", { nested: "escaped\\\"quote" }]',
  "[first,\n second]",
])("redacts nested YAML flow credential %s across chunks", (value) => {
  for (const prefix of ["{ password: ", "[ secret: "]) {
    for (const suffix of [", status: ok }", "]"]) {
      expect(redactCredentialText(prefix + value + suffix)).toBe(prefix + "[REDACTED]" + suffix)
      for (let split = 0; split <= value.length; split++) {
        const state = pendingCredentialAssignmentState(prefix + value.slice(0, split))!
        const rest = value.slice(split) + suffix
        expect(rest.slice(consumeCredentialAssignment(rest, state))).toBe(suffix)
      }
    }
  }
})

it.each(["Cookie", "Set-Cookie", "cookie", "SET-COOKIE"])("redacts %s headers and streamed cookie values", (header) => {
  const credential = "session=secret; other=private&value; Path=/; HttpOnly"
  const prefix = `${header}: `
  const suffix = "\nstatus: ok"
  expect(redactCredentialText(prefix + credential + suffix)).toBe(prefix + "[REDACTED]" + suffix)
  expect(redactCredentialText(`{"${header}":"${credential}","status":"ok"}`)).toBe(`{"${header}":"[REDACTED]","status":"ok"}`)
  for (let split = 0; split <= credential.length; split++) {
    const first = prefix + credential.slice(0, split)
    expect(credentialTextMayContinue(first)).toBe(true)
    const state = pendingAuthorizationState(first)
    const rest = credential.slice(split) + suffix
    expect(state?.cookie).toBe(true)
    expect(rest.slice(consumeAuthorization(rest, state!))).toBe(suffix)
  }
  for (let split = 1; split <= header.length; split++) {
    expect(pendingCredentialTextSuffix(header.slice(0, split))).toBe(header.slice(0, split))
  }
})


describe("structured credential redaction", () => {
  it.each(["password", "secret", "api_key"])("redacts the complete YAML %s plain scalar across chunks", (key) => {
    const prefix = `  ${key}: `
    const scalar = "correct horse\tbattery"
    const suffix = "\n  status: ok"
    expect(redactCredentialText(prefix + scalar + suffix)).toBe(prefix + "[REDACTED]" + suffix)
    for (let split = 1; split < scalar.length; split++) {
      const state = pendingCredentialAssignmentState(prefix + scalar.slice(0, split))!
      const rest = scalar.slice(split) + suffix
      const boundary = consumeCredentialAssignment(rest, state)
      expect((state.yamlPlain?.pending ?? "") + rest.slice(boundary)).toBe(suffix)
    }
  })
})

it("bounds streamed YAML plain credential whitespace while preserving dedents", () => {
  const state = pendingCredentialAssignmentState("config:\n  password: sensitive")!
  for (const chunk of ["\n", ...Array.from({ length: 100 }, () => " ".repeat(1000)), ...Array.from({ length: 100 }, () => "\r\n".repeat(1000))]) {
    expect(consumeCredentialAssignment(chunk, state)).toBe(chunk.length)
    expect(state.yamlPlain!.pending!.length).toBeLessThanOrEqual(4096)
    expect(state.yamlPlain!.spaces).toBeLessThanOrEqual(3)
  }
  expect(consumeCredentialAssignment("    more secret", state)).toBe(15)
  expect(state.yamlPlain!.pending).toBe("")
  const suffix = "\r\n  status: ok"
  const boundary = consumeCredentialAssignment(suffix, state)
  expect(state.yamlPlain!.pending + suffix.slice(boundary)).toBe(suffix)
})


it.each(["\r", "\n", "\r\n"])("redacts YAML scalars with %j line endings across chunks", (newline) => {
  for (const scalar of [
    `correct horse${newline}    battery staple`,
    `|${newline}    correct horse${newline}    battery staple`,
    `>- ${newline}    correct horse${newline}    battery staple`,
  ]) {
    const prefix = `config:${newline}  password: `
    const suffix = `${newline}  status: ok${newline}next: retained`
    expect(redactCredentialText(prefix + scalar + suffix)).toBe(prefix + "[REDACTED]" + suffix)
    for (let split = 0; split <= scalar.length; split++) {
      const state = pendingCredentialAssignmentState(prefix + scalar.slice(0, split))!
      const rest = scalar.slice(split) + suffix
      const boundary = consumeCredentialAssignment(rest, state)
      expect((state.yaml?.whitespace ?? state.yamlPlain?.pending ?? "") + rest.slice(boundary), `split ${split}`).toBe(suffix)
    }
  }
})

it.each(["\n", "\r", "\r\n"])("preserves empty YAML credentials with %j line endings", (newline) => {
  for (const comment of ["", " # unset"]) {
    const input = `password:${comment}${newline}publicSetting: value`
    expect(redactCredentialText(input)).toBe(input)
    for (let split = "password:".length; split <= input.indexOf("publicSetting"); split++) {
      const prefix = input.slice(0, split)
      const state = pendingCredentialAssignmentState(prefix)
      if (!state) continue
      const suffix = input.slice(split)
      expect(suffix.slice(consumeCredentialAssignment(suffix, state))).toContain("publicSetting: value")
    }
  }
})

it.each(['`printf hunter2`', '`printf "hunter2"`', '`printf hunter2`tail', '`printf \\`hunter2\\``'])("redacts complete backtick substitutions: %s", (value) => {
  expect(redactCredentialText(`PASSWORD=${value};status=ok`)).toBe("PASSWORD=[REDACTED];status=ok")
  for (let split = 0; split <= value.length; split++) {
    const state = pendingCredentialAssignmentState(`PASSWORD=${value.slice(0, split)}`)
    expect(state).toBeDefined()
    if (!state) throw new Error("Expected credential continuation state")
    const suffix = `${value.slice(split)};status=ok`
    expect(suffix.slice(consumeCredentialAssignment(suffix, state))).toBe(";status=ok")
  }
})

it("redacts immediate credential assignments", () => {
  expect(redactCredentialText("PASSWORD := hunter2;status=ok")).toBe("PASSWORD := [REDACTED];status=ok")
})

it.each(["<(printf hunter2)", ">(cat hunter2)", "<(printf $(echo hunter2))", ">(cat hunter2)tail"])("redacts process substitutions across every split: %s", (value) => {
  expect(redactCredentialText(`PASSWORD=${value};status=ok`)).toBe("PASSWORD=[REDACTED];status=ok")
  for (let split = 0; split <= value.length; split++) {
    const state = pendingCredentialAssignmentState(`PASSWORD=${value.slice(0, split)}`)
    expect(state).toBeDefined()
    if (!state) throw new Error("Expected credential continuation state")
    const suffix = `${value.slice(split)};status=ok`
    expect(suffix.slice(consumeCredentialAssignment(suffix, state))).toBe(";status=ok")
  }
})

it.each(["bearer", "BEARER", "bEaReR", "basic", "BASIC"])("redacts completed alphabetic credentials for %s", (scheme) => {
  expect(redactCredentialText(`${scheme} abcdef`)).toBe(`${scheme} [REDACTED]`)
  expect(redactCredentialText(`${scheme} abcdef\nstatus=ok`)).toBe(`${scheme} [REDACTED]\nstatus=ok`)
})

describe("multiline YAML block transitions, edge-case secrets, and offset consumption", () => {
  it.each(["\n", "\r\n", "\r"])("tracks multiple YAML literal/folded blocks (%j endings) across enter, body, and dedent", (nl) => {
    const input = [
      "sections:",
      "  first: |",
      '    password: "prose-in-literal"',
      "    api_key: prose-literal-key",
      "    token: prose-literal-token",
      "  real_api_key: secret-one",
      "  second: >-",
      '    secret: "prose-in-folded"',
      "    client_secret: prose-folded-secret",
      "  password: secret-two",
      "  third: |-",
      "    key: prose-strip",
      "    access_token: prose-strip-token",
      "  fourth: >+",
      "    api_token: prose-keep-token",
      "  clientSecret: secret-three",
      "  status: ok",
    ].join(nl)

    const expected = input
      .replace("secret-one", "[REDACTED]")
      .replace("secret-two", "[REDACTED]")
      .replace("secret-three", "[REDACTED]")

    expect(redactCredentialText(input)).toBe(expected)
  })

  it("handles multiline .netrc password context and single-line JSON with mixed keys", () => {
    const netrc = "machine api.example.com\n  login deploy\n  password netrc-secret-value\nstatus=ok"
    expect(redactCredentialText(netrc)).toBe("machine api.example.com\n  login deploy\n  password [REDACTED]\nstatus=ok")

    const json = JSON.stringify({
      key: "not-a-secret",
      token: "also-ordinary",
      apiKey: "real-api-key",
      clientSecret: "real-client-secret",
      authorization: "Bearer bearer-secret",
      nested: { key: "still-ordinary", accessToken: "real-access-token" },
    })
    const redacted = redactCredentialText(json)
    expect(redacted).toContain('"key":"not-a-secret"')
    expect(redacted).toContain('"token":"also-ordinary"')
    expect(redacted).toContain('"key":"still-ordinary"')
    expect(redacted).not.toContain("real-api-key")
    expect(redacted).not.toContain("real-client-secret")
    expect(redacted).not.toContain("bearer-secret")
    expect(redacted).not.toContain("real-access-token")
  })

  it("supports explicit startOffset in consumeCredentialAssignment and consumeAuthorization", () => {
    const assignText = 'prefix api_key="secret value";status=ok'
    const assignStart = assignText.indexOf('"')
    const assignState = { escaped: false, started: false }
    expect(consumeCredentialAssignment(assignText, assignState, assignStart)).toBe('"secret value"'.length)

    const authText = 'prefix Authorization: Custom-Auth secret-token;status=ok'
    const authStart = authText.indexOf("Custom-Auth")
    const authState = { escaped: false }
    expect(consumeAuthorization(authText, authState, authStart)).toBe("Custom-Auth secret-token".length)
  })
})
