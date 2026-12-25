import type { TicketViewPullRequest } from "./types.ts";

const pullStates: Record<TicketViewPullRequest["state"], string> = { open: "Open", closed: "Closed", merged: "Merged", unknown: "" };

const has = <Map extends object>(map: Map, key: string): key is Extract<keyof Map, string> => Object.hasOwn(map, key);

export const pullStateLabel = (state: string) => (has(pullStates, state) ? pullStates[state] : "");

export const pullName = ({ ref }: TicketViewPullRequest) => ref?.number && `${ref.repo.owner}/${ref.repo.name} #${ref.displayNumber ?? ref.number}`;
