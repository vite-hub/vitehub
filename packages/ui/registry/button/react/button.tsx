"use client";

import "../../core/vitehub.css";
import "../button.css";
import { Button as ButtonPart } from "@ui-sdk/react/button";
import { LoaderCircle } from "lucide-react";
import { useContext } from "react";
import type { HTMLAttributes } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import type { NoEmits } from "../../core/contract.ts";
import type { ButtonProps as ButtonContract, ButtonSlots } from "../types.ts";
import { ButtonLinkContext } from "./link.ts";

export type ButtonProps = ReactProps<ButtonContract, NoEmits, ButtonSlots> & Omit<HTMLAttributes<HTMLElement>, "children">;

export function Button({ variant = "outline", size = "md", type = "button", to, external, label, loading = false, disabled = false, icon, trailing, children, ...rest }: ButtonProps) {
  const Link = useContext(ButtonLinkContext);
  const part = { ...rest, "data-slot": "button", "data-variant": variant, "data-size": size, "data-loading": loading ? "" : undefined, "aria-busy": loading ? true : undefined };
  const content = (
    <>
      {loading ? <LoaderCircle data-slot="button-spinner" aria-hidden="true" /> : icon}
      {children ?? label}
      {trailing}
    </>
  );
  if (!to || disabled || loading) return <ButtonPart {...part} type={type} disabled={disabled || loading}>{content}</ButtonPart>;
  return Link ? <Link {...part} to={to} external={external}>{content}</Link> : <a {...part} href={to}>{content}</a>;
}
