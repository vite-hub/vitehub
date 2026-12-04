export const tutorialRoute = "/learn";

export function isIsolatedTutorialPath(path: string): boolean {
  return path === tutorialRoute || path.startsWith(`${tutorialRoute}/`);
}
