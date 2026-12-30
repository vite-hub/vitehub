import { createContext } from "react";
import type { ComponentType, ReactNode } from "react";

export type ButtonLink = ComponentType<{ to: string; external?: boolean; children?: ReactNode }>;

export const ButtonLinkContext = createContext<ButtonLink | undefined>(undefined);
