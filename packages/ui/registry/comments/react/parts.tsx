"use client";

import { Button as ButtonPart } from "@ui-sdk/react/button";
import { Dialog as DialogRoot, DialogBackdrop, DialogContent } from "@ui-sdk/react/dialog";
import { Menu, MenuContent, MenuGroup, MenuItem, MenuItemIcon, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { createElement } from "react";
import type { ComponentProps, MouseEventHandler, ReactElement, ReactNode } from "react";
import { drawnIcon } from "@vite-hub/ui/comments/core";

const camel = (key: string) => key.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

const camelled = (record: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(record).map(([key, value]) => [camel(key), value]));

export type IconProps = Omit<ComponentProps<"svg">, "children"> & { name: string };

export function Icon({ name, ...attrs }: IconProps) {
  const { attributes, shapes } = drawnIcon(name);
  return (
    <svg {...camelled(attributes)} aria-hidden="true" data-slot="icon" {...attrs} height="1em" viewBox="0 0 24 24" width="1em">
      {shapes.map(([tag, shape], index) => createElement(tag, { ...camelled(shape), key: index }))}
    </svg>
  );
}

type Color = "primary" | "secondary" | "success" | "info" | "warning" | "error" | "neutral";
type Variant = "solid" | "outline" | "soft" | "subtle" | "ghost" | "link";

function variantOf(color: Color, variant: Variant): string | undefined {
  if (variant === "ghost" || variant === "link") return variant;
  if (color === "error") return "destructive";
  if (variant === "soft" || variant === "subtle") return "soft";
  return variant === "solid" ? "solid" : undefined;
}

export type ButtonProps = Omit<ComponentProps<"button">, "color" | "onClick"> & {
  onClick?: MouseEventHandler<HTMLElement>;
  color?: Color;
  icon?: string;
  label?: string;
  loading?: boolean;
  size?: string;
  variant?: Variant;
};

export function Button({ color = "primary", icon, label, loading = false, size = "md", variant = "solid", type = "button", disabled = false, children, ...rest }: ButtonProps) {
  const leading = loading ? "i-lucide-loader-circle" : icon;
  return (
    <ButtonPart
      {...rest}
      aria-busy={loading ? "true" : rest["aria-busy"]}
      data-size={size}
      data-slot="button"
      data-variant={variantOf(color, variant)}
      disabled={disabled || loading}
      type={type}
    >
      {leading ? <Icon data-slot={loading ? "spinner" : undefined} name={leading} /> : null}
      {children ?? (label ? <span>{label}</span> : null)}
    </ButtonPart>
  );
}

export interface ModalProps {
  open: boolean;
  title: string;
  content: string;
  overlay: string;
  onClose: () => void;
  children?: ReactNode;
}

export function Modal({ open, title, content, overlay, onClose, children }: ModalProps) {
  return (
    <DialogRoot open={open} onOpenChange={(next: boolean) => next || onClose()}>
      <DialogBackdrop className={overlay} />
      <DialogContent aria-label={title} className={content}>{children}</DialogContent>
    </DialogRoot>
  );
}

export interface MenuEntry {
  label: string;
  icon?: string;
  onSelect: () => void | Promise<void>;
}

export interface DropdownMenuProps {
  items: readonly (readonly MenuEntry[])[];
  className: string;
  trigger: (props: ComponentProps<"button">) => ReactElement;
}

export function DropdownMenu({ items, className, trigger }: DropdownMenuProps) {
  const triggerOf = ({ "data-slot": _slot, children: _children, ...props }: Record<string, unknown>) => {
    // SAFETY: the part passes the props of its button, typed wider than a button.
    const button = props as ComponentProps<"button">;
    return trigger(button);
  };
  return (
    <Menu>
      <MenuTrigger render={triggerOf} />
      <MenuContent align="end" className={className} sideOffset={8}>
        {items.flatMap((group, index) => [
          index ? <MenuSeparator key={`separator-${index}`} /> : null,
          <MenuGroup key={`group-${index}`}>
            {group.map((item) => (
              <MenuItem key={item.label} label={item.label} onSelect={() => void item.onSelect()}>
                {item.icon ? <MenuItemIcon><Icon name={item.icon} /></MenuItemIcon> : null}
                <span>{item.label}</span>
              </MenuItem>
            ))}
          </MenuGroup>,
        ])}
      </MenuContent>
    </Menu>
  );
}
