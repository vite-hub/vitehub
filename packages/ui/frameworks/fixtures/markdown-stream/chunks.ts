const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

export const chunks = [
  "# Streaming notes\n\nA paragraph with `inline",
  " code` and a [link](#details).\n\n- first item\n- second item\n\n| Name | Value |\n| --- | --- |\n| alpha | 1 |\n| beta | 2 |\n\n",
  "```diff\n- const old = 1;\n+ const next = 2;\n```\n\n```ts showLineNumbers {2} [src/deploy.ts]\nconst one = 1;\nconst two = 2;\n",
  "const three = 3;\n```\n\n```ts showLineNumbers collapse={2-3} [src/fold.ts]\nconst a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\n```\n\nThe cost is $O(",
  "n)$ per message, and the total is\n\n$$\nx^2 + y^2\n$$\n\n",
  `![A single pixel](${pixel})\n\n`,
  "A last line with **bold** text.\n",
];

export const whole = chunks.join("");
