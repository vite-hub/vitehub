import { Field, FieldDescription, FieldError, FieldLabel } from "../../field/react/index.ts";
import { Input } from "../../input/react/index.ts";

export function FieldExample() {
  return (
    <div data-slot="example-field" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", maxWidth: "24rem" }}>
      <Field name="project">
        <FieldLabel label="Project name" />
        <Input placeholder="my-app" />
        <FieldDescription>Lowercase letters, digits, and dashes.</FieldDescription>
      </Field>
      <Field name="domain" invalid>
        <FieldLabel label="Domain" />
        <Input defaultValue="not a domain" />
        <FieldError>Enter a domain such as app.example.com.</FieldError>
      </Field>
    </div>
  );
}
