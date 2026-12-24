const regions = "[data-ui-sdk-announcer]";

export const says = text => page => page.waitForFunction(([selector, expected]) => [...document.querySelectorAll(selector)].some(region => region.textContent === expected), [regions, text]);

export const quiet = page => page.waitForFunction(selector => [...document.querySelectorAll(selector)].every(region => !region.textContent), regions, { timeout: 20_000 });
