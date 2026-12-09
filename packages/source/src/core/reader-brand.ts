/**
 * Identifies Source readers across package entry points without loading a Source
 * or inferring the result format from the shape of a generic reader.
 */
export const sourceReaderBrand = Symbol.for("vitehub.source.reader")
