"use client";

import "../../core/vitehub.css";
import "../filter-search.css";
import { LoaderCircle, X } from "lucide-react";
import { useId, useRef } from "react";
import type { HTMLAttributes, Ref } from "react";
import { choicesErrorMessage, choicesFieldAria, choicesFieldKeydown, choicesStateAttributes, choicesStatusMessage, clearChoices, writeChoicesText } from "../../../src/internal/choices-input-core.ts";
import type { ChoicesInputModel } from "../../../src/internal/choices-input-core.ts";
import { renderSlot } from "../../core/react/props.ts";
import type { ReactProps } from "../../core/react/props.ts";
import type { FilterSearchOptions, FilterSearchSlots } from "../types.ts";

export type FilterSearchProps = ReactProps<FilterSearchOptions & { choices: ChoicesInputModel }, Record<never, never>, FilterSearchSlots> & Omit<HTMLAttributes<HTMLDivElement>, "children"> & { ref?: Ref<HTMLDivElement> };

export function FilterSearch({ choices, label = "Search", clearLabel = "Clear", placeholder, size = "md", leading, trailing, "loading-icon": loadingIcon, "clear-icon": clearIcon, error, ref, ...rest }: FilterSearchProps) {
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  const state = (slot: string) => choicesStateAttributes(slot, choices);
  const failed = choices.status === "error";

  return (
    <div {...rest} ref={ref} {...state("filter-search")} data-size={size}>
      <div data-slot="filter-search-control" data-leading={leading ? "" : undefined}>
        <input
          ref={input}
          autoComplete="off"
          {...choicesFieldAria(choices.status, { errorId, label })}
          {...state("filter-search-input")}
          enterKeyHint="search"
          spellCheck={false}
          type="text"
          value={choices.text}
          placeholder={placeholder}
          onChange={(event) => writeChoicesText(choices, event.target.value)}
          onKeyDown={(event) => choicesFieldKeydown(choices, event.nativeEvent)}
        />
        {leading ? <span data-slot="filter-search-leading">{leading}</span> : null}
        <span data-slot="filter-search-trailing">
          {choices.status === "thinking"
            ? loadingIcon ?? <LoaderCircle data-slot="filter-search-spinner" aria-hidden="true" />
            : choices.text === ""
              ? null
              : <button aria-label={clearLabel} {...state("filter-search-clear")} type="button" onClick={() => clearChoices(choices)}>{clearIcon ?? <X aria-hidden="true" />}</button>}
          {trailing}
        </span>
      </div>
      <div aria-atomic="true" aria-live="polite" {...state("filter-search-status")} role="status">{choicesStatusMessage(choices)}</div>
      {failed
        ? (
            <div data-slot="filter-search-recovery">
              <p id={errorId} {...state("filter-search-error")}>{error ? renderSlot(error, { error: choices.error }) : choicesErrorMessage(choices.error)}</p>
              {error
                ? null
                : (
                    <button
                      type="button"
                      onClick={() => {
                        input.current?.focus();
                        void choices.submit();
                      }}
                    >
                      Retry search
                    </button>
                  )}
            </div>
          )
        : null}
    </div>
  );
}
