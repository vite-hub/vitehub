import { describe, expect, it } from "vitest"

import { negotiate } from "../src/negotiate.ts"
import type { Encoding } from "../src/types.ts"

const all: Encoding[] = ["zstd", "br", "gzip"]
const encoding = (header: string | null, encodings = all) => negotiate(header, encodings).encoding
const refused = (header: string | null) => negotiate(header, all).identityRefused

describe("negotiate", () => {
  it("answers identity without an Accept-Encoding header", () => {
    expect(negotiate(null, all)).toEqual({ encoding: undefined, identityRefused: false })
  })

  it("answers identity for an empty header", () => {
    expect(negotiate("", all)).toEqual({ encoding: undefined, identityRefused: false })
  })

  it("picks the highest q", () => {
    expect(encoding("gzip;q=0.5, br;q=0.8")).toBe("br")
    expect(encoding("zstd;q=0.1, gzip;q=0.2")).toBe("gzip")
    expect(encoding("gzip;q=1, br;q=0.999")).toBe("gzip")
  })

  it("breaks ties in the order of the offered encodings", () => {
    expect(encoding("gzip, br, zstd")).toBe("zstd")
    expect(encoding("gzip, br")).toBe("br")
    expect(encoding("gzip, br", ["gzip", "br"])).toBe("gzip")
  })

  it("never picks an encoding it does not offer", () => {
    expect(encoding("zstd", ["br", "gzip"])).toBeUndefined()
    expect(encoding("compress, deflate")).toBeUndefined()
    expect(encoding("zstd, br, gzip", [])).toBeUndefined()
  })

  it("reads x-gzip as gzip", () => {
    expect(encoding("x-gzip")).toBe("gzip")
    expect(encoding("x-gzip;q=0, gzip")).toBeUndefined()
  })

  it("matches case-insensitively and ignores whitespace", () => {
    expect(encoding("  GZIP ; Q=0.5 ,BR;q=0.4")).toBe("gzip")
  })

  it("gives * to the encodings the header does not list", () => {
    expect(encoding("*")).toBe("zstd")
    expect(encoding("zstd;q=0.2, *;q=0.5")).toBe("br")
    expect(encoding("*;q=0.5, gzip")).toBe("gzip")
  })

  it("lets an explicit q=0 refuse an encoding over * and duplicates", () => {
    expect(encoding("zstd;q=0, *")).toBe("br")
    expect(encoding("gzip, gzip;q=0", ["gzip"])).toBeUndefined()
    expect(encoding("gzip;q=0, gzip", ["gzip"])).toBeUndefined()
    expect(encoding("*;q=0")).toBeUndefined()
  })

  it("keeps the highest q of an encoding listed twice", () => {
    expect(encoding("gzip;q=0.2, br;q=0.5, gzip;q=0.9")).toBe("gzip")
  })

  it("accepts q with up to three decimals", () => {
    expect(encoding("gzip;q=0.001")).toBe("gzip")
    expect(encoding("gzip;q=0.000")).toBeUndefined()
    expect(encoding("gzip;q=1.000")).toBe("gzip")
    expect(encoding("gzip;q=0., br;q=0.5")).toBe("br")
  })

  it("ignores an element with an invalid q", () => {
    for (const q of ["2", "1.5", "0.0001", "-1", "abc", "", "1.001", ".5"]) {
      expect(encoding(`gzip;q=${q}`), q).toBeUndefined()
    }
    expect(encoding("gzip;q=2, br")).toBe("br")
  })

  it("reads parameters other than q as no weight", () => {
    expect(encoding("gzip;level=1")).toBe("gzip")
  })

  it("selects identity when identity has a strictly higher q than the best offered encoding", () => {
    expect(negotiate("gzip;q=0.1, identity;q=1", all)).toEqual({ encoding: undefined, identityRefused: false })
    expect(negotiate("gzip;q=0.5, identity;q=0.8", ["gzip"])).toEqual({ encoding: undefined, identityRefused: false })
    expect(negotiate("gzip;q=0.5, identity", ["gzip"])).toEqual({ encoding: undefined, identityRefused: false })
    expect(negotiate("gzip;q=0.5, *;q=0.8", ["gzip"])).toEqual({ encoding: undefined, identityRefused: false })
    expect(negotiate("gzip;q=0.5, identity;q=0.5", ["gzip"])).toEqual({ encoding: "gzip", identityRefused: false })
    expect(negotiate("gzip;q=0.8, identity;q=0.5", ["gzip"])).toEqual({ encoding: "gzip", identityRefused: false })
    expect(negotiate("gzip;q=0.5", ["gzip"])).toEqual({ encoding: "gzip", identityRefused: false })
  })

  it("detects a refused identity", () => {
    expect(refused("identity;q=0")).toBe(true)
    expect(refused("gzip, identity;q=0")).toBe(true)
    expect(refused("*;q=0")).toBe(true)
    expect(refused("*;q=0, identity")).toBe(false)
    expect(refused("*;q=0, identity;q=0.5")).toBe(false)
    expect(refused("identity;q=0.001")).toBe(false)
    expect(refused("gzip;q=0")).toBe(false)
    expect(refused(null)).toBe(false)
  })
})
