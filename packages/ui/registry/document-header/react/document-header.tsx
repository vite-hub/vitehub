"use client";

import "../../core/vitehub.css";
import "../document-header.css";
import { ChevronDown } from "lucide-react";
import { useId } from "react";
import type { HTMLAttributes, ReactNode } from "react";
import { useModel } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { NoEmits } from "../../core/contract.ts";
import type { DocumentHeaderEmits, DocumentHeaderProps as DocumentHeaderContract, DocumentHeaderRowProps as DocumentHeaderRowContract, DocumentHeaderRowSlots, DocumentHeaderSlots } from "../types.ts";

export type DocumentHeaderProps = Omit<ReactProps<DocumentHeaderContract, DocumentHeaderEmits, DocumentHeaderSlots>, "title"> & { title?: ReactNode } & Omit<HTMLAttributes<HTMLElement>, "children" | "title">;
export type DocumentHeaderRowProps = ReactProps<DocumentHeaderRowContract, NoEmits, DocumentHeaderRowSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children" | "title">;

export function DocumentHeader({ title, expanded: controlled, defaultExpanded = false, moreLabel = "See more", lessLabel = "See less", onExpandedChange, eyebrow, actions, more, children, ...rest }: DocumentHeaderProps) {
  const moreId = useId();
  const [expanded, setExpanded] = useModel(controlled, defaultExpanded, onExpandedChange);
  const defaultWordPair = moreLabel === "See more" && lessLabel === "See less";
  return (
    <header {...rest} data-slot="document-header" data-expanded={expanded ? "" : undefined}>
      {eyebrow !== undefined && <div data-slot="document-header-eyebrow">{eyebrow}</div>}
      <div data-slot="document-header-top">
        {title ? <div data-slot="document-header-heading">{typeof title === "string" ? <h1 data-slot="document-header-title">{title}</h1> : title}</div> : null}
        {(actions !== undefined || more !== undefined) && (
          <div data-slot="document-header-actions">
            {more !== undefined && (
              <button type="button" data-slot="document-header-toggle" aria-controls={moreId} aria-expanded={expanded ? "true" : "false"} onClick={() => setExpanded(!expanded)}>
                {defaultWordPair
                  ? (
                    <span>
                      See <span data-slot="document-header-toggle-word">
                        <span aria-hidden={expanded ? "true" : undefined}>more</span>
                        <span aria-hidden={!expanded ? "true" : undefined}>less</span>
                      </span>
                    </span>
                  )
                  : <span>{expanded ? lessLabel : moreLabel}</span>}
                <ChevronDown data-slot="document-header-toggle-icon" aria-hidden="true" />
              </button>
            )}
            {actions}
          </div>
        )}
      </div>
      {(children !== undefined || more !== undefined) && (
        <dl data-slot="document-header-meta">
          {children !== undefined && <div data-slot="document-header-primary">{children}</div>}
          {more !== undefined && (
            <div id={moreId} data-slot="document-header-more" inert={!expanded}>
              <div data-slot="document-header-more-inner">{more}</div>
            </div>
          )}
        </dl>
      )}
    </header>
  );
}

export function DocumentHeaderRow({ label, control, description, error, missing, wide, icon, "label-trailing": labelTrailing, children, ...rest }: DocumentHeaderRowProps) {
  return (
    <div {...rest} data-slot="document-header-row" data-wide={wide ? "" : undefined} data-error={error ? "" : undefined}>
      <dt data-slot="document-header-label" title={description}>
        {icon !== undefined && <span data-slot="document-header-label-icon" aria-hidden="true">{icon}</span>}
        {control ? <label htmlFor={control} data-slot="document-header-label-text">{label}</label> : <span data-slot="document-header-label-text">{label}</span>}
        {missing && <span data-slot="document-header-missing" aria-hidden="true" />}
        {labelTrailing}
      </dt>
      <dd data-slot="document-header-value">
        {children}
        {error && <p id={control ? `${control}-error` : undefined} data-slot="document-header-error">{error}</p>}
      </dd>
    </div>
  );
}
