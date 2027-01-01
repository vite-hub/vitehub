/** The shapes of an icon on its 24 by 24 grid: `[tag, attributes]` for each element. */
export type IconShapes = ReadonlyArray<readonly [string, Readonly<Record<string, string>>]>;

const elementPattern = /<(\w+)((?:\s+[\w:-]+="[^"]*")*)\s*\/?>/g;

function attributesOf(source: string): Record<string, string> {
  return Object.fromEntries([...source.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, key, value]) => [key!, value!]));
}

export function iconShapes(name: string, body: string): Array<[string, Record<string, string>]> {
  const group = /^<g((?:\s+[\w:-]+="[^"]*")*)>(.*)<\/g>$/s.exec(body);
  const shared = group ? attributesOf(group[1]!) : {};
  const content = group ? group[2]! : body;
  const found: Array<[string, Record<string, string>]> = [];
  for (const [, tag, attributes] of content.matchAll(elementPattern)) {
    if (tag === "g" || tag === "svg") throw new TypeError(`The Lucide icon "${name}" nests elements, which the icon of the parts does not draw.`);
    const own = { ...shared, ...attributesOf(attributes!) };
    if (own["stroke-width"] === "2") own["stroke-width"] = lucideStroke["stroke-width"]!;
    found.push([tag!, own]);
  }
  if (!found.length || content.replaceAll(elementPattern, "").trim()) throw new TypeError(`The Lucide icon "${name}" has a body that the icon of the parts cannot draw: ${body}`);
  return found;
}

/** The stroke of every Lucide icon, thinner than the 2px of the Lucide set. An icon drawn from shapes without it sets it on its `<svg>`. */
export const lucideStroke: Readonly<Record<string, string>> = { fill: "none", stroke: "currentColor", "stroke-linecap": "round", "stroke-linejoin": "round", "stroke-width": "1.5" };

/** The MingCute icons among the default icons of the parts, as filled paths. Every build of the parts draws them itself. */
export const filledIcons: ReadonlyMap<string, string> = new Map([
  ["i-mingcute-add-line", "M13 13v6c-.036.543-.428 1-1 1s-.964-.457-1-1v-6H5c-.543-.036-1-.428-1-1s.457-.964 1-1h6V5c.036-.543.428-1 1-1s.964.457 1 1v6h6c.543.036 1 .428 1 1s-.457.964-1 1Z"],
  ["i-mingcute-arrow-up-line", "m11 6.757l-3.95 3.95c-.481.423-1.233.381-1.573-.207c-.235-.407-.139-.867.159-1.207l5.657-5.657c.149-.131.254-.207.448-.259c.36-.096.695.021.966.259l5.657 5.657c.298.34.394.8.159 1.207c-.34.588-1.092.63-1.573.207L13 6.757V20c-.036.543-.428 1-1 1s-.964-.457-1-1Z"],
  ["i-mingcute-chat-1-line", "M9.741 15.966c-.842-.226-.996-1.396-.241-1.832c.175-.101.302-.121.5-.134h2c.36.024.68.178.866.5c.132.228.168.504.1.759c-.122.453-.515.711-.966.741h-2Zm0-4c-.842-.226-.996-1.396-.241-1.832c.175-.101.302-.121.5-.134h5c.451.03.844.288.966.741c.176.656-.327 1.217-.966 1.259h-5ZM5.92 21.997C4.253 21.885 3.051 20.684 3 19v-6.5c.017-.987.146-1.962.453-2.903c1.359-4.17 5.432-6.945 9.827-6.565a9.5 9.5 0 0 1 4.634 1.661c5.681 3.984 5.369 12.434-.587 15.99c-1.465.875-3.129 1.288-4.827 1.317H6Zm5.993-16.974c-3.01.233-5.655 2.334-6.565 5.213c-.235.744-.333 1.505-.348 2.283v6.441c.016.389.184.741.542.926c.159.082.321.107.498.114h6.441c1.155-.022 2.274-.252 3.317-.762a7.57 7.57 0 0 0 3.178-2.954c3.055-5.216-1.053-11.724-7.063-11.261"],
]);
