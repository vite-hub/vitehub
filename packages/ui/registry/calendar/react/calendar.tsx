"use client";

import "../../core/vitehub.css";
import "../calendar.css";
import { Calendar as CalendarPart, CalendarDay, CalendarGrid, CalendarHeading, CalendarNext, CalendarPrevious, CalendarWeekday, CalendarWeekdays, CalendarWeeks } from "@ui-sdk/react/calendar";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ComponentProps } from "react";
import type { ReactProps } from "../../core/react/props.ts";
import type { CalendarEmits, CalendarProps as CalendarContract, CalendarSlots } from "../types.ts";

type Contract = ReactProps<CalendarContract, CalendarEmits, CalendarSlots>;

export type CalendarProps = Contract & Omit<ComponentProps<"div">, keyof Contract>;

export function Calendar({ onValueChange, disabled = false, readOnly = false, "previous-icon": previousIcon, "next-icon": nextIcon, children, ...rest }: CalendarProps) {
  return (
    <CalendarPart {...rest} onValueChange={(next) => onValueChange?.(typeof next === "string" ? next : null)} disabled={disabled || undefined} readOnly={readOnly || undefined}>
      {children ?? (
        <>
          <CalendarPrevious>{previousIcon ?? <ChevronLeft aria-hidden="true" />}</CalendarPrevious>
          <CalendarHeading />
          <CalendarNext>{nextIcon ?? <ChevronRight aria-hidden="true" />}</CalendarNext>
          <CalendarGrid>
            <CalendarWeekdays>{(index) => <CalendarWeekday index={index} />}</CalendarWeekdays>
            <CalendarWeeks>{(cell) => <CalendarDay value={cell.date} />}</CalendarWeeks>
          </CalendarGrid>
        </>
      )}
    </CalendarPart>
  );
}
