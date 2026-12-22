/**
 * Which characters a code accepts: `"digits"`, `"letters"`, `"alphanumeric"`,
 * or a regular expression that each character must match, like `/[A-F0-9]/i`.
 * @stable
 */
type OTPInputPattern = "digits" | "letters" | "alphanumeric" | RegExp;
/**
 * One slot of the code, rendered from the value and the selection.
 * @stable
 */
type OTPInputSlotData = {
    /** The character in the slot, or null when it's empty. */
    char: string | null;
    /** Whether the slot is where typing goes: the selected character, or the empty slot after the last one. */
    active: boolean;
    /** Whether the slot should draw a caret: it's active and empty. The real caret is hidden. */
    hasFakeCaret: boolean;
};
type Selection = {
    start: number;
    end: number;
};
/** Whether every character of `text` fits the pattern. */
declare function fitsPattern(text: string, pattern: OTPInputPattern): boolean;
/** Whether a whole value is a code the input can hold: no longer than `maxLength`, every character allowed. */
declare function isValidCode(value: string, pattern: OTPInputPattern, maxLength: number): boolean;
/** The keyboard a pattern asks for on touch screens. */
declare function inputModeFor(pattern: OTPInputPattern): "text" | "numeric";
declare function patternAttribute(pattern: OTPInputPattern, length: number, tooShort: boolean): string | undefined;
/**
 * What inserted text becomes. Full-width characters from an input method,
 * like "１２３", become their plain forms, and so do another script's digits,
 * like "٤٨٢", unless the pattern takes them as they are. Codes are often written "123 456"
 * or "123-456", so spaces and dashes go. Null when anything else doesn't fit
 * the pattern, like "Your code is 123456", which is ignored rather than half
 * pasted.
 */
declare function pastedCode(text: string, pattern: OTPInputPattern): string | null;
/**
 * The value after inserting text over a selection, cut to `maxLength`. A
 * whole code replaces everything, wherever the caret was.
 */
declare function insertCode(value: string, selection: Selection, text: string, maxLength: number): string;
/**
 * Where the selection goes after the caret moves, so the slot under the caret
 * is selected and typing replaces it. A caret after the last character, in a
 * code that isn't full, stays: the next character goes there. `previous` is
 * the selection before the move, which says whether an arrow key went back.
 * Returns null when the selection should stay as it is.
 */
declare function slotSelection(selection: Selection, previous: Selection | null, length: number, maxLength: number): {
    start: number;
    end: number;
    direction: "forward" | "backward";
} | null;
/** Where the selection starts on focus: the empty slot after the code, or its last character when it's full. */
declare function focusSelection(length: number, maxLength: number): {
    start: number;
    end: number;
};
/** The selection a press on slot `index` makes: that character, or the empty slot after the code. */
declare function pressSelection(index: number, length: number, maxLength: number): {
    start: number;
    end: number;
};
/**
 * Where an arrow key, Home or End moves the selection, a slot at a time: onto
 * the character before or after, or the empty slot after the code. Null for
 * any other key. Right to left, the arrows swap.
 */
declare function keySelection(key: string, selection: Selection, length: number, maxLength: number, rtl?: boolean): {
    start: number;
    end: number;
} | null;
/** The slots rendered from the value, and the selection while focused. */
declare function slotsOf(value: string, maxLength: number, selection: Selection | null): OTPInputSlotData[];
export { fitsPattern, focusSelection, inputModeFor, insertCode, isValidCode, keySelection, type OTPInputPattern, type OTPInputSlotData, pastedCode, patternAttribute, pressSelection, type Selection, slotSelection, slotsOf, };
