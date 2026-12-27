"use client";

import "../../core/vitehub.css";
import "../avatar.css";
import { Avatar as AvatarPart, AvatarFallback as AvatarFallbackPart, AvatarImage as AvatarImagePart } from "@ui-sdk/react/avatar";
import type { ComponentProps } from "react";
import type { NoEmits } from "../../core/contract.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { AvatarFallbackSlots, AvatarImageProps as AvatarImageContract, AvatarProps as AvatarContract, AvatarSlots } from "../types.ts";

export type AvatarProps = ReactProps<AvatarContract, NoEmits, AvatarSlots> & Omit<ComponentProps<typeof AvatarPart>, "children">;
export type AvatarImageProps = ReactProps<AvatarImageContract> & Omit<ComponentProps<typeof AvatarImagePart>, "src" | "alt">;
export type AvatarFallbackProps = ReactProps<NoEmits, NoEmits, AvatarFallbackSlots> & Omit<ComponentProps<typeof AvatarFallbackPart>, "children">;

export function AvatarImage({ alt = "", ...rest }: AvatarImageProps) {
  return <AvatarImagePart {...rest} data-slot="avatar-image" alt={alt} />;
}

export function AvatarFallback(props: AvatarFallbackProps) {
  return <AvatarFallbackPart {...props} data-slot="avatar-fallback" />;
}

export function Avatar({ size = "md", src, alt, fallback, children, ...rest }: AvatarProps) {
  return (
    <AvatarPart {...rest} data-slot="avatar" data-size={size}>
      {children ?? (
        <>
          {src ? <AvatarImage src={src} alt={alt ?? ""} /> : null}
          <AvatarFallback>{fallback}</AvatarFallback>
        </>
      )}
    </AvatarPart>
  );
}
